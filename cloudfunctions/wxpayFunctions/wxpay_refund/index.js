/**
 * 微信支付 - 申请退款
 */
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const { callModule } = require('../lib/module-call');

exports.main = async (event = {}) => {
  const transactionId = event.transaction_id || event.transactionId;
  const outRefundNo = event.out_refund_no || event.outRefundNo;
  const amount = event.amount || {};
  const refundAmount = Math.round(Number(amount.refund));
  const totalAmount = Math.round(Number(amount.total));

  if (!transactionId || !outRefundNo) {
    const err = new Error('缺少 transaction_id 或 out_refund_no');
    err.code = 'BAD_REQUEST';
    throw err;
  }
  if (!Number.isFinite(refundAmount) || refundAmount <= 0 || !Number.isFinite(totalAmount) || totalAmount <= 0) {
    const err = new Error('退款金额非法');
    err.code = 'BAD_REQUEST';
    throw err;
  }

  return callModule('wxpay_refund', {
    transaction_id: String(transactionId),
    out_refund_no: String(outRefundNo),
    reason: String(event.reason || '商家退款').slice(0, 80),
    amount: {
      refund: refundAmount,
      total: totalAmount,
      currency: 'CNY',
    },
  });
};
