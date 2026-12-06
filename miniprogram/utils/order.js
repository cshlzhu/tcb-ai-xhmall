/**
 * 订单展示工具
 *
 * 约定（新订单）：
 * - order.priceUnit === 'cent' 时，items[].price 单位为分
 * - order.totalAmount / goodsAmount / deliveryFee 一律为分
 * - 历史订单没有 priceUnit，items[].price 是元，totalAmount 仍是分
 */

export const ORDER_STATUS_TEXT = {
  NOTPAY: '待付款',
  PAID: '待发货',
  SHIPPED: '待收货',
  FINISHED: '已完成',
  CLOSED: '已关闭',
  REFUNDED: '已退款',
};

export const ORDER_TABS = [
  { label: '全部', status: '' },
  { label: '待付款', status: 'NOTPAY' },
  { label: '待发货', status: 'PAID' },
  { label: '待收货', status: 'SHIPPED' },
  { label: '已完成', status: 'FINISHED' },
];

/**
 * 分 -> "12.00"
 * @param {number} cents
 * @returns {string}
 */
export function formatPrice(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n)) return '0.00';
  return (n / 100).toFixed(2);
}

/**
 * 日期格式化 "2026-12-06 18:30"
 * @param {Date|string|number} value
 * @returns {string}
 */
export function formatDateTime(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '';

  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}

/**
 * 订单状态文案
 * @param {string} status
 * @param {Object} [order] 原始订单，用于补充"关闭后已退款"这类细分状态
 * @returns {string}
 */
export function getStatusText(status, order) {
  if (status === 'CLOSED' && order) {
    if (order.refundStatus === 'SUCCESS') return '已关闭（已退款）';
    if (order.refundStatus === 'FAILED') return '已关闭（退款处理中）';
  }
  return ORDER_STATUS_TEXT[status] || '未知状态';
}

/**
 * 把订单文档整理成页面直接可用的结构
 * @param {Object} order
 * @returns {Object|null}
 */
export function formatOrder(order) {
  if (!order) return null;
  const isCentUnit = order.priceUnit === 'cent';

  const items = (order.items || []).map((item) => ({
    ...item,
    // 历史订单的单价是元，新订单是分
    priceText: isCentUnit ? formatPrice(item.price) : Number(item.price || 0).toFixed(2),
  }));

  return {
    ...order,
    items,
    statusText: getStatusText(order.status, order),
    createTimeText: formatDateTime(order.createTime),
    payTimeText: formatDateTime(order.payTime),
    shipTimeText: formatDateTime(order.shipTime),
    completeTimeText: formatDateTime(order.completeTime),
    finalPrice: formatPrice(order.totalAmount),
    goodsAmountText: formatPrice(order.goodsAmount !== undefined ? order.goodsAmount : order.totalAmount),
    deliveryFeeText: formatPrice(order.deliveryFee || 0),
    hasDeliveryFee: Number(order.deliveryFee || 0) > 0,
  };
}

/**
 * 订单进度步骤（下单 / 付款 / 发货 / 收货）
 * @param {Object} order 已格式化或原始订单
 * @returns {Array<Object>}
 */
export function buildStatusSteps(order) {
  if (!order) return [];
  const createTimeText = order.createTimeText || formatDateTime(order.createTime);
  const payTimeText = order.payTimeText || formatDateTime(order.payTime);
  const shipTimeText = order.shipTimeText || formatDateTime(order.shipTime);
  const completeTimeText = order.completeTimeText || formatDateTime(order.completeTime);
  const status = order.status;

  return [
    { title: '下单', desc: createTimeText, status: 'finish' },
    { title: '付款', desc: payTimeText || '等待付款', status: status === 'NOTPAY' ? 'wait' : 'finish' },
    {
      title: '发货',
      desc: shipTimeText || '等待发货',
      status: ['NOTPAY', 'PAID'].includes(status) ? 'wait' : 'finish',
    },
    { title: '收货', desc: completeTimeText || '等待收货', status: status === 'FINISHED' ? 'finish' : 'wait' },
  ];
}
