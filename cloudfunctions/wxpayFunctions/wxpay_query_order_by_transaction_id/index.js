/**
 * 微信支付 - 按微信支付订单号查询订单
 */
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const { callModule } = require('../lib/module-call');

exports.main = async (event = {}) => {
  const transactionId = event.transaction_id || event.transactionId;
  if (!transactionId) {
    const err = new Error('缺少 transaction_id');
    err.code = 'BAD_REQUEST';
    throw err;
  }
  return callModule('wxpay_query_order_by_transaction_id', { transaction_id: String(transactionId) });
};
