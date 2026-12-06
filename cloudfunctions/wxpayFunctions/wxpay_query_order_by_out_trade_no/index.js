/**
 * 微信支付 - 根据商户订单号查询订单
 */
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const { callModule } = require('../lib/module-call');

exports.main = async (event = {}) => {
  const outTradeNo = event.out_trade_no || event.outTradeNo;
  if (!outTradeNo) {
    const err = new Error('缺少 out_trade_no');
    err.code = 'BAD_REQUEST';
    throw err;
  }
  return callModule('wxpay_query_order_by_out_trade_no', { out_trade_no: String(outTradeNo) });
};
