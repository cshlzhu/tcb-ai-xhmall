/**
 * 应用运行配置
 *
 * 优先读取云数据库 config 集合中 _id 为 'app' 的文档，读不到时使用默认值。
 * 这样配送费、起送价、是否开启支付都能在控制台改，不用重新发版。
 *
 * 文档示例（config/app）：
 * {
 *   "_id": "app",
 *   "paymentEnabled": true,
 *   "deliveryFee": 200,
 *   "freeDeliveryThreshold": 1990,
 *   "minGoodsAmount": 500,
 *   "payProvider": "cloudbase_module",
 *   "subMchId": "",
 *   "callbackFunction": "wxpay_transaction_callback",
 *   "autoCloseMinutes": 30
 * }
 */
const cloud = require('wx-server-sdk');

const DEFAULTS = {
  // 是否允许下单支付；false 时下单接口直接拒绝（不再有"跳过支付"分支）
  paymentEnabled: true,
  // 配送费，单位分
  deliveryFee: 200,
  // 商品金额满该值免配送费，单位分
  freeDeliveryThreshold: 1990,
  // 起送金额，单位分
  minGoodsAmount: 500,
  // 支付通道：cloudbase_module（云开发微信支付模板） | cloudpay（cloud.cloudPay 云调用）
  payProvider: 'cloudbase_module',
  // cloudpay 模式必填：云开发控制台绑定的子商户号
  subMchId: '',
  // 支付回调云函数名
  callbackFunction: 'wxpay_transaction_callback',
  // 未支付订单超时关单时长（分钟）
  autoCloseMinutes: 30,
};

const CACHE_TTL = 60 * 1000;
let cache = null;
let cacheAt = 0;

/**
 * 读取应用配置（进程内缓存 60 秒）
 * @param {boolean} force 是否强制刷新
 * @returns {Promise<Object>}
 */
async function getAppConfig(force = false) {
  const now = Date.now();
  if (!force && cache && now - cacheAt < CACHE_TTL) {
    return cache;
  }

  const db = cloud.database();
  let doc = {};
  try {
    const res = await db.collection('config').doc('app').get();
    doc = (res && res.data) || {};
  } catch (err) {
    // config 集合或 app 文档不存在属于正常情况，走默认值
    doc = {};
  }

  cache = Object.assign({}, DEFAULTS, doc);
  cacheAt = now;
  return cache;
}

/**
 * 元 -> 分，四舍五入取整。非法值返回 0。
 * @param {number|string} yuan
 * @returns {number}
 */
function toCents(yuan) {
  const n = Number(yuan);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100);
}

/**
 * 分 -> 元字符串，用于展示
 * @param {number} cents
 * @returns {string}
 */
function toYuanText(cents) {
  const n = Number(cents) || 0;
  return (n / 100).toFixed(2);
}

module.exports = {
  DEFAULTS,
  getAppConfig,
  toCents,
  toYuanText,
};
