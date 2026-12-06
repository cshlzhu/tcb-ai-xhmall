/**
 * 支付网关
 *
 * 支持两种官方通道，通过 config/app.payProvider 切换：
 * - cloudbase_module：云开发「微信支付」模板提供的 wxpay_order 模块（默认）
 * - cloudpay：wx-server-sdk 的 cloud.cloudPay.unifiedOrder 云调用
 *
 * 两者返回的支付参数结构不同，这里统一归一化为 wx.requestPayment 需要的字段。
 */
const cloud = require('wx-server-sdk');

const REQUIRED_FIELDS = ['timeStamp', 'nonceStr', 'package', 'paySign'];

/**
 * 包装成带错误码的业务错误
 * @param {string} message
 * @param {string} code
 * @returns {Error}
 */
function payError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * 把各种返回结构里的支付参数找出来
 * @param {any} result
 * @returns {Object|null}
 */
function pickPayment(result) {
  const candidates = [
    result,
    result && result.payment,
    result && result.data,
    result && result.data && result.data.payment,
    result && result.data && result.data.data,
    result && result.data && result.data.data && result.data.data.payment,
  ];
  for (const item of candidates) {
    if (item && typeof item === 'object' && item.paySign && item.package) {
      return item;
    }
  }
  return null;
}

/**
 * 归一化支付参数，保证交给 wx.requestPayment 的字段齐全
 * @param {Object} raw
 * @returns {Object}
 */
function normalizePayment(raw) {
  if (!raw) {
    throw payError('支付参数缺失，请检查微信支付配置', 'PAY_PARAMS_MISSING');
  }
  const payment = {
    timeStamp: String(raw.timeStamp || raw.timestamp || ''),
    nonceStr: raw.nonceStr || raw.noncestr || '',
    package: raw.package || raw.packageValue || '',
    paySign: raw.paySign || raw.sign || '',
    signType: raw.signType || raw.sign_type || 'RSA',
  };
  const missing = REQUIRED_FIELDS.filter((key) => !payment[key]);
  if (missing.length) {
    throw payError(`支付参数不完整（缺少 ${missing.join(', ')}）`, 'PAY_PARAMS_INCOMPLETE');
  }
  return payment;
}

/**
 * 统一下单
 * @param {Object} params
 * @param {string} params.outTradeNo 商户订单号
 * @param {number} params.totalAmount 金额（分）
 * @param {string} params.body 商品描述
 * @param {string} params.openid 付款用户 openid
 * @param {Object} params.config 应用配置
 * @returns {Promise<Object>} 归一化后的支付参数
 */
async function unifiedOrder({ outTradeNo, totalAmount, body, openid, config }) {
  const total = Math.round(Number(totalAmount));
  if (!Number.isFinite(total) || total <= 0) {
    throw payError('订单金额异常，无法发起支付', 'PAY_AMOUNT_INVALID');
  }

  if (config.payProvider === 'cloudpay') {
    return unifiedOrderByCloudPay({ outTradeNo, total, body, config });
  }
  return unifiedOrderByModule({ outTradeNo, total, body, openid });
}

/**
 * 通道一：cloud.cloudPay.unifiedOrder（需要绑定子商户号）
 */
async function unifiedOrderByCloudPay({ outTradeNo, total, body, config }) {
  if (!config.subMchId) {
    throw payError('未配置 subMchId，无法使用 cloudpay 通道', 'PAY_NOT_CONFIGURED');
  }
  let res;
  try {
    res = await cloud.cloudPay.unifiedOrder({
      body: body || '商品购买',
      outTradeNo,
      spbillCreateIp: '127.0.0.1',
      subMchId: String(config.subMchId),
      totalFee: total,
      envId: cloud.DYNAMIC_CURRENT_ENV,
      functionName: config.callbackFunction,
      tradeType: 'JSAPI',
    });
  } catch (err) {
    throw payError(`统一下单失败：${err.message || err}`, 'PAY_UNIFIED_ORDER_FAILED');
  }

  const ok = res && (res.returnCode === 'SUCCESS' || res.return_code === 'SUCCESS');
  const bizOk = res && (res.resultCode === 'SUCCESS' || res.result_code === 'SUCCESS');
  if (!ok || !bizOk) {
    throw payError(
      `统一下单被拒绝：${(res && (res.errCodeDes || res.err_code_des || res.returnMsg)) || '未知原因'}`,
      'PAY_UNIFIED_ORDER_REJECTED'
    );
  }
  return normalizePayment(res.payment || res);
}

/**
 * 通道二：cloudbase_module 的 wxpay_order 模块
 */
async function unifiedOrderByModule({ outTradeNo, total, body, openid }) {
  if (!openid) {
    throw payError('缺少付款用户 openid', 'PAY_NO_OPENID');
  }

  let res;
  try {
    res = await cloud.callFunction({
      name: 'cloudbase_module',
      data: {
        name: 'wxpay_order',
        data: {
          description: body || '商品购买',
          out_trade_no: outTradeNo,
          amount: { total, currency: 'CNY' },
          payer: { openid },
        },
      },
    });
  } catch (err) {
    const message = String((err && err.message) || err);
    if (/FUNCTION_NOT_FOUND|not found|does not exist/i.test(message)) {
      throw payError(
        '微信支付未配置：云开发控制台中不存在 cloudbase_module 云函数，请先开通微信支付',
        'PAY_NOT_CONFIGURED'
      );
    }
    throw payError(`调用支付模块失败：${message}`, 'PAY_MODULE_CALL_FAILED');
  }

  const result = (res && res.result) || {};
  if (typeof result.code === 'number' && result.code !== 0) {
    throw payError(result.msg || `下单失败（code=${result.code}）`, 'PAY_MODULE_REJECTED');
  }
  return normalizePayment(pickPayment(result));
}

/**
 * 关闭微信侧订单（尽力而为）
 *
 * 本地把订单置为关闭之后，微信侧可能仍然可以付款。不关掉的话，
 * 用户手里留着的支付页仍能完成支付，钱会落进一个已关闭的订单，
 * 只能靠 wxpay_transaction_callback 的退款兜底。所以这里尽量主动关一次。
 *
 * @param {Object} params
 * @param {string} params.outTradeNo
 * @param {Object} params.config
 * @returns {Promise<{ok: boolean, reason: string}>}
 */
async function closeWxOrder({ outTradeNo, config }) {
  if (!outTradeNo) return { ok: false, reason: '缺少商户单号' };

  if (config.payProvider === 'cloudpay') {
    if (!config.subMchId || !cloud.cloudPay || typeof cloud.cloudPay.closeOrder !== 'function') {
      return { ok: false, reason: 'cloudpay 关单能力不可用' };
    }
    try {
      await cloud.cloudPay.closeOrder({ subMchId: String(config.subMchId), outTradeNo });
      return { ok: true, reason: '' };
    } catch (err) {
      return { ok: false, reason: String((err && err.message) || err) };
    }
  }

  try {
    const res = await cloud.callFunction({
      name: 'cloudbase_module',
      data: { name: 'wxpay_close_order', data: { out_trade_no: outTradeNo } },
    });
    const result = (res && res.result) || {};
    if (typeof result.code === 'number' && result.code !== 0) {
      return { ok: false, reason: result.msg || `关单失败（code=${result.code}）` };
    }
    return { ok: true, reason: '' };
  } catch (err) {
    return { ok: false, reason: String((err && err.message) || err) };
  }
}

module.exports = { unifiedOrder, closeWxOrder, normalizePayment, pickPayment };
