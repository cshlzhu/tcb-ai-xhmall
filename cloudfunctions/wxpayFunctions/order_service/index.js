/**
 * 订单服务
 *
 * 设计原则：
 * 1. 金额一律由服务端按 products 集合现价重算，客户端只传 productId + count。
 * 2. 身份一律取云函数上下文的 OPENID，客户端传的 openid 一概不信。
 * 3. 订单状态只能通过本模块的受控方法流转，不再接受客户端直传 status。
 * 4. 支付成功后的业务副作用（扣库存、清购物车）放在支付回调里做，不放前端。
 */
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const { getAppConfig, toCents, toYuanText } = require('../lib/config');
const { getOpenId, isAdmin, requireAdmin } = require('../lib/auth');
const { unifiedOrder, closeWxOrder } = require('../lib/pay');

const STATUS = {
  NOTPAY: 'NOTPAY',
  PAID: 'PAID',
  SHIPPED: 'SHIPPED',
  FINISHED: 'FINISHED',
  CLOSED: 'CLOSED',
  REFUNDED: 'REFUNDED',
};

const MAX_ITEM_COUNT = 999;

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

function badRequest(message, code = 'BAD_REQUEST') {
  const err = new Error(message);
  err.code = code;
  return err;
}

function forbidden(message) {
  const err = new Error(message);
  err.code = 'FORBIDDEN';
  return err;
}

function getDb() {
  return cloud.database();
}

/**
 * 合并并校验客户端传入的商品行，重复 productId 累加数量
 * @param {Array} raw
 * @returns {Array<{productId: string, count: number}>}
 */
function normalizeItems(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return [];

  const merged = new Map();
  raw.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const productId = String(item.productId || item._id || '').trim();
    const count = Math.floor(Number(item.count));
    if (!productId || !Number.isFinite(count) || count <= 0) return;
    const next = (merged.get(productId) || 0) + Math.min(count, MAX_ITEM_COUNT);
    merged.set(productId, Math.min(next, MAX_ITEM_COUNT));
  });

  return Array.from(merged.entries()).map(([productId, count]) => ({ productId, count }));
}

/**
 * 收货地址归一化：同时兼容微信地址簿和自建校园地址（校区/楼栋/房号）
 * @param {Object} raw
 * @returns {Object|null}
 */
function normalizeAddress(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const address = {
    name: String(raw.name || raw.userName || '').trim(),
    phone: String(raw.phone || raw.telNumber || '').trim(),
    campus: String(raw.campus || '').trim(),
    building: String(raw.building || '').trim(),
    room: String(raw.room || '').trim(),
    detail: String(
      raw.detailInfo ||
        raw.detail ||
        [raw.provinceName, raw.cityName, raw.countyName, raw.detailInfo].filter(Boolean).join('')
    ).trim(),
  };

  if (!address.name && !address.phone && !address.detail) return null;
  return address;
}

function buildOutTradeNo() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `WX${Date.now()}${rand}`;
}

/**
 * 读取并校验商品，返回用于落单的快照（价格单位：分）
 * @param {string} productId
 * @param {number} count
 * @returns {Promise<Object>}
 */
async function loadProductSnapshot(productId, count) {
  const db = getDb();
  let product = null;
  try {
    const res = await db.collection('products').doc(productId).get();
    product = res && res.data;
  } catch (err) {
    product = null;
  }
  if (!product) throw badRequest(`商品不存在或已删除（${productId}）`, 'PRODUCT_NOT_FOUND');
  if (product.isActive === false) throw badRequest(`「${product.name}」已下架`, 'PRODUCT_OFFLINE');

  const unitPrice = toCents(product.price);
  if (unitPrice <= 0) throw badRequest(`「${product.name}」价格异常`, 'PRODUCT_PRICE_INVALID');

  if (typeof product.stock === 'number' && product.stock < count) {
    throw badRequest(
      `「${product.name}」库存不足，仅剩 ${Math.max(product.stock, 0)} 件`,
      'PRODUCT_STOCK_NOT_ENOUGH'
    );
  }

  return {
    productId,
    name: product.name,
    spec: product.spec || '',
    coverUrl: product.coverUrl || '',
    price: unitPrice, // 分
    count,
  };
}

/**
 * 按配置计算商品金额 / 配送费 / 应付金额
 * @param {number} goodsAmount
 * @param {Object} config
 * @returns {{deliveryFee: number, totalAmount: number}}
 */
function calcAmount(goodsAmount, config) {
  const threshold = Number(config.freeDeliveryThreshold) || 0;
  const baseFee = Math.max(Math.round(Number(config.deliveryFee) || 0), 0);
  const deliveryFee = threshold > 0 && goodsAmount >= threshold ? 0 : baseFee;
  return { deliveryFee, totalAmount: goodsAmount + deliveryFee };
}

async function getOrderDoc(orderId) {
  if (!orderId) throw badRequest('缺少订单号');
  const db = getDb();
  let order = null;
  try {
    const res = await db.collection('orders').doc(String(orderId)).get();
    order = res && res.data;
  } catch (err) {
    order = null;
  }
  if (!order) throw badRequest('订单不存在', 'ORDER_NOT_FOUND');
  return order;
}

function isExpired(order, minutes) {
  const limit = Number(minutes) || 0;
  if (limit <= 0 || !order.createTime) return false;
  const createAt = new Date(order.createTime).getTime();
  if (!Number.isFinite(createAt)) return false;
  return Date.now() - createAt > limit * 60 * 1000;
}

async function touchOrder(orderId, data) {
  const db = getDb();
  await db.collection('orders').doc(orderId).update({
    data: Object.assign({ updateTime: new Date() }, data),
  });
}

/* ------------------------------------------------------------------ */
/* 下单                                                                */
/* ------------------------------------------------------------------ */

/**
 * 创建订单并发起支付
 * @param {Object} event
 * @param {Array} event.items [{productId, count}]
 * @param {Object} event.address
 * @param {string} [event.remark]
 * @param {Array<string>} [event.cartItemIds]
 * @returns {Promise<Object>}
 */
async function createOrder(event = {}) {
  const openid = getOpenId();
  if (!openid) throw forbidden('未获取到用户身份，请在小程序内使用');

  const config = await getAppConfig();
  if (!config.paymentEnabled) {
    throw badRequest('支付通道暂时关闭，请稍后再试', 'PAY_DISABLED');
  }

  const lines = normalizeItems(event.items);
  if (lines.length === 0) throw badRequest('订单中没有有效商品', 'EMPTY_ORDER');

  const address = normalizeAddress(event.address);
  if (!address) throw badRequest('请先选择收货地址', 'ADDRESS_REQUIRED');

  // 1. 逐项校验商品并用服务端现价计价
  const items = [];
  let goodsAmount = 0;
  for (const line of lines) {
    const snapshot = await loadProductSnapshot(line.productId, line.count);
    goodsAmount += snapshot.price * snapshot.count;
    items.push(snapshot);
  }

  const minGoodsAmount = Math.max(Math.round(Number(config.minGoodsAmount) || 0), 0);
  if (goodsAmount < minGoodsAmount) {
    throw badRequest(`未达起送金额，需满 ¥${toYuanText(minGoodsAmount)}`, 'BELOW_MIN_AMOUNT');
  }

  const { deliveryFee, totalAmount } = calcAmount(goodsAmount, config);
  const cartItemIds = Array.isArray(event.cartItemIds) ? event.cartItemIds.filter(Boolean).map(String) : [];
  const outTradeNo = buildOutTradeNo();
  const db = getDb();

  // 2. 落单（未支付状态），支付成功前不扣库存、不清购物车
  const orderRes = await db.collection('orders').add({
    data: {
      outTradeNo,
      priceUnit: 'cent',
      status: STATUS.NOTPAY,
      items,
      goodsAmount,
      deliveryFee,
      totalAmount,
      address,
      remark: String(event.remark || '').slice(0, 100),
      cartItemIds,
      _openid: openid,
      createTime: new Date(),
      updateTime: new Date(),
    },
  });

  const orderId = orderRes._id;

  // 3. 统一下单，失败则关单，避免留下永远付不了的脏单
  try {
    const payment = await unifiedOrder({
      outTradeNo,
      totalAmount,
      body: items.map((item) => item.name).join('、').slice(0, 120),
      openid,
      config,
    });

    return {
      orderId,
      outTradeNo,
      goodsAmount,
      deliveryFee,
      totalAmount,
      payment,
    };
  } catch (err) {
    // 下单失败：关单留痕，避免留下永远付不了的脏订单
    try {
      await touchOrder(orderId, {
        status: STATUS.CLOSED,
        closeTime: new Date(),
        closeReason: err.message || '统一下单失败',
      });
    } catch (closeErr) {
      console.error('[order_service] 关单失败', { orderId, error: closeErr.message });
    }
    throw err;
  }
}

/**
 * 对已有未支付订单重新拉起支付（复用原商户单号，不再新建订单）
 * @param {Object} event
 * @param {string} event.orderId
 * @returns {Promise<Object>}
 */
async function repayOrder(event = {}) {
  const openid = getOpenId();
  if (!openid) throw forbidden('未获取到用户身份');

  const order = await getOrderDoc(event.orderId);
  if (order._openid !== openid) throw forbidden('无权操作该订单');

  if (order.status !== STATUS.NOTPAY) {
    throw badRequest(`订单当前状态为「${order.status}」，无需支付`, 'ORDER_NOT_PAYABLE');
  }

  const config = await getAppConfig();
  if (isExpired(order, config.autoCloseMinutes)) {
    // 先关微信侧，避免用户手里的支付页还能把这单付掉
    const wxClose = await closeWxOrder({ outTradeNo: order.outTradeNo, config });
    if (!wxClose.ok) {
      console.warn('[order_service] 超时关单时微信侧关闭失败', {
        orderId: order._id,
        outTradeNo: order.outTradeNo,
        reason: wxClose.reason,
      });
    }
    await touchOrder(order._id, {
      status: STATUS.CLOSED,
      closeTime: new Date(),
      closeReason: '支付超时自动关闭',
    });
    throw badRequest('订单已超时关闭，请重新下单', 'ORDER_EXPIRED');
  }

  if (!order.outTradeNo) throw badRequest('订单缺少商户单号，无法支付', 'ORDER_NO_OUT_TRADE_NO');

  const payment = await unifiedOrder({
    outTradeNo: order.outTradeNo,
    totalAmount: order.totalAmount,
    body: (order.items || []).map((item) => item.name).join('、').slice(0, 120),
    openid,
    config,
  });

  return {
    orderId: order._id,
    outTradeNo: order.outTradeNo,
    totalAmount: order.totalAmount,
    payment,
  };
}

/* ------------------------------------------------------------------ */
/* 状态流转                                                            */
/* ------------------------------------------------------------------ */

/**
 * 用户取消未支付订单
 */
async function cancelOrder(event = {}) {
  const openid = getOpenId();
  const order = await getOrderDoc(event.orderId);
  if (order._openid !== openid) throw forbidden('无权操作该订单');
  if (order.status !== STATUS.NOTPAY) throw badRequest('只有待付款订单可以取消', 'ORDER_NOT_CANCELABLE');

  // 关掉微信侧订单，否则用户取消后手里的支付页仍能付款
  const config = await getAppConfig();
  const wxClose = await closeWxOrder({ outTradeNo: order.outTradeNo, config });
  if (!wxClose.ok) {
    console.warn('[order_service] 用户取消订单时微信侧关闭失败', {
      orderId: order._id,
      outTradeNo: order.outTradeNo,
      reason: wxClose.reason,
    });
  }

  await touchOrder(order._id, {
    status: STATUS.CLOSED,
    closeTime: new Date(),
    closeReason: '用户取消',
  });
  return { orderId: order._id, status: STATUS.CLOSED };
}

/**
 * 用户确认收货
 */
async function confirmOrder(event = {}) {
  const openid = getOpenId();
  const order = await getOrderDoc(event.orderId);
  if (order._openid !== openid) throw forbidden('无权操作该订单');
  if (order.status !== STATUS.SHIPPED) {
    throw badRequest('只有已发货订单可以确认收货', 'ORDER_NOT_SHIPPED');
  }

  await touchOrder(order._id, {
    status: STATUS.FINISHED,
    completeTime: new Date(),
  });
  return { orderId: order._id, status: STATUS.FINISHED };
}

/**
 * 商家发货（管理端）
 */
async function shipOrder(event = {}) {
  await requireAdmin();
  const order = await getOrderDoc(event.orderId);
  if (order.status !== STATUS.PAID) {
    throw badRequest('只有已支付订单可以发货', 'ORDER_NOT_PAID');
  }

  await touchOrder(order._id, {
    status: STATUS.SHIPPED,
    shipTime: new Date(),
    deliveryInfo: String(event.deliveryInfo || '').slice(0, 200),
  });
  return { orderId: order._id, status: STATUS.SHIPPED };
}

/**
 * 商家发起全额退款（管理端）
 */
async function refundOrder(event = {}) {
  await requireAdmin();
  const order = await getOrderDoc(event.orderId);

  if (order.refundStatus === 'SUCCESS') {
    throw badRequest('该订单已退款', 'ORDER_ALREADY_REFUNDED');
  }
  if (![STATUS.PAID, STATUS.SHIPPED, STATUS.FINISHED].includes(order.status)) {
    throw badRequest(`订单状态为「${order.status}」，不可退款`, 'ORDER_NOT_REFUNDABLE');
  }
  if (!order.transactionId) {
    throw badRequest('该订单没有微信支付流水，无法原路退款', 'ORDER_NO_TRANSACTION');
  }

  const refundAmount = Math.round(Number(order.totalAmount));
  const outRefundNo = `RF${order.outTradeNo}`;

  let result = {};
  try {
    const res = await cloud.callFunction({
      name: 'cloudbase_module',
      data: {
        name: 'wxpay_refund',
        data: {
          transaction_id: order.transactionId,
          out_refund_no: outRefundNo,
          reason: String(event.reason || '商家退款').slice(0, 80),
          amount: {
            refund: refundAmount,
            total: refundAmount,
            currency: 'CNY',
          },
        },
      },
    });
    result = (res && res.result) || {};
  } catch (err) {
    throw badRequest(`退款调用失败：${err.message || err}`, 'REFUND_CALL_FAILED');
  }

  if (typeof result.code === 'number' && result.code !== 0) {
    throw badRequest(result.msg || `退款被拒绝（code=${result.code}）`, 'REFUND_REJECTED');
  }

  await touchOrder(order._id, {
    status: STATUS.REFUNDED,
    refundStatus: 'SUCCESS',
    refundAmount,
    refundReason: String(event.reason || '商家退款').slice(0, 80),
    refundNo: outRefundNo,
    refundTime: new Date(),
  });

  return {
    orderId: order._id,
    status: STATUS.REFUNDED,
    refundAmount,
  };
}

/* ------------------------------------------------------------------ */
/* 查询                                                                */
/* ------------------------------------------------------------------ */

/**
 * 订单详情：本人或管理员可读
 */
async function getOrder(event = {}) {
  const openid = getOpenId();
  const order = await getOrderDoc(event.orderId);

  if (order._openid !== openid) {
    const admin = await isAdmin(openid);
    if (!admin) throw forbidden('无权查看该订单');
  }
  return { order };
}

/**
 * 我的订单列表
 */
async function listMine(event = {}) {
  const openid = getOpenId();
  if (!openid) throw forbidden('未获取到用户身份');

  const db = getDb();
  const where = { _openid: openid };
  if (event.status) where.status = String(event.status);

  const limit = Math.min(Math.max(Number(event.limit) || 30, 1), 100);
  const res = await db.collection('orders').where(where).orderBy('createTime', 'desc').limit(limit).get();
  return { orders: res.data || [] };
}

/**
 * 管理端订单列表
 */
async function listAdmin(event = {}) {
  await requireAdmin();

  const db = getDb();
  const _ = db.command;
  const limit = Math.min(Math.max(Number(event.limit) || 50, 1), 100);

  let where;
  if (event.status === 'NEED_MANUAL') {
    // 需人工处理的异常单（如订单关闭后收到支付、自动退款失败）
    where = { needManualCheck: true };
  } else if (event.status) {
    where = { status: String(event.status) };
  } else {
    where = { status: _.in([STATUS.PAID, STATUS.SHIPPED, STATUS.FINISHED, STATUS.REFUNDED]) };
  }

  const res = await db.collection('orders').where(where).orderBy('createTime', 'desc').limit(limit).get();

  // 异常单数量单独统计，让管理端一眼能看到"有钱的事没处理完"
  let needManualCount = 0;
  try {
    const countRes = await db.collection('orders').where({ needManualCheck: true }).count();
    needManualCount = (countRes && countRes.total) || 0;
  } catch (err) {
    needManualCount = 0;
  }

  return { orders: res.data || [], needManualCount };
}

/**
 * 当前用户是否为管理员（结果只取决于服务端上下文）
 */
async function getAdminStatus() {
  const openid = getOpenId();
  const admin = await isAdmin(openid);
  return { isAdmin: admin, openid };
}

module.exports = {
  STATUS,
  createOrder,
  repayOrder,
  cancelOrder,
  confirmOrder,
  shipOrder,
  refundOrder,
  getOrder,
  listMine,
  listAdmin,
  getAdminStatus,
};
