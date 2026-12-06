/**
 * 微信支付 - 通过商户退款单号查询单笔退款
 */
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const { callModule } = require('../lib/module-call');

exports.main = async (event = {}) => {
  const outRefundNo = event.out_refund_no || event.outRefundNo;
  if (!outRefundNo) {
    const err = new Error('缺少 out_refund_no');
    err.code = 'BAD_REQUEST';
    throw err;
  }
  return callModule('wxpay_refund_query', {
    params: { out_refund_no: String(outRefundNo) },
  });
};
