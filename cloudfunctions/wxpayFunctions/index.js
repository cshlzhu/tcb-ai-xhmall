/**
 * 微信支付 / 订单云函数统一入口
 *
 * 所有业务方法统一返回 { success, ...payload } / { success:false, code, message }，
 * 前端只判断 success，错误提示直接用 message。
 */
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const orderService = require('./order_service/index');
const queryByOutTradeNo = require('./wxpay_query_order_by_out_trade_no/index');
const queryByTransactionId = require('./wxpay_query_order_by_transaction_id/index');
const refund = require('./wxpay_refund/index');
const refundQuery = require('./wxpay_refund_query/index');

/**
 * 统一异常包装
 * @param {Function} handler
 * @param {Object} payload
 * @returns {Promise<Object>}
 */
async function run(handler, payload) {
  try {
    const result = await handler(payload || {});
    return Object.assign({ success: true }, result);
  } catch (err) {
    console.error('[wxpayFunctions] 业务失败', {
      code: err && err.code,
      message: err && err.message,
    });
    return {
      success: false,
      code: (err && err.code) || 'INTERNAL_ERROR',
      message: (err && err.message) || '服务异常，请稍后重试',
    };
  }
}

exports.main = async (event = {}) => {
  const type = event.type;
  const data = event.data || {};

  switch (type) {
    // ---------- 下单与支付 ----------
    case 'order_create':
    case 'wxpay_order': // 兼容旧调用名
      return run(orderService.createOrder, data);

    case 'order_repay':
      return run(orderService.repayOrder, data);

    // ---------- 订单状态 ----------
    case 'order_cancel':
      return run(orderService.cancelOrder, data);

    case 'order_confirm':
    case 'update_order_status': // 兼容旧调用名，仅保留确认收货语义
      return run(orderService.confirmOrder, data);

    case 'order_ship':
      return run(orderService.shipOrder, data);

    case 'order_refund':
      return run(orderService.refundOrder, data);

    // ---------- 查询 ----------
    case 'order_get':
      return run(orderService.getOrder, data);

    case 'order_list_mine':
      return run(orderService.listMine, data);

    case 'order_list_admin':
    case 'admin_list_orders': // 兼容旧调用名
      return run(orderService.listAdmin, data);

    case 'check_admin':
      // 不再接受客户端传入 openid，一律以云函数上下文身份为准
      return run(orderService.getAdminStatus, {});

    // ---------- 支付单据工具（运维/对账用） ----------
    case 'wxpay_query_order_by_out_trade_no':
      return run(queryByOutTradeNo.main, data);

    case 'wxpay_query_order_by_transaction_id':
      return run(queryByTransactionId.main, data);

    case 'wxpay_refund':
      return run(refund.main, data);

    case 'wxpay_refund_query':
      return run(refundQuery.main, data);

    default:
      return {
        success: false,
        code: 'UNIMPLEMENTED',
        message: `未实现的方法：${type || '(empty)'}`,
      };
  }
};
