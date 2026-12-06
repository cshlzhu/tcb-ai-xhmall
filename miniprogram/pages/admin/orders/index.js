// pages/admin/orders/index.js
//
// 管理端订单：鉴权由云函数负责（requireAdmin），前端只负责展示与触发发货。
import { formatOrder } from '../../../utils/order';

Page({
  data: {
    orders: [],
    isLoading: true,
    forbidden: false,
    shippingId: '',
    // 需人工处理的异常单（关闭后支付、自动退款失败等）
    needManualCount: 0,
    showNeedManual: false,
  },

  onLoad() {
    this.loadOrders();
  },

  onShow() {
    this.loadOrders(this.data.showNeedManual ? 'NEED_MANUAL' : '');
  },

  onPullDownRefresh() {
    this.loadOrders(this.data.showNeedManual ? 'NEED_MANUAL' : '').then(() => wx.stopPullDownRefresh());
  },

  /**
   * 加载订单（云函数内部校验管理员身份）
   * @param {string} [status] 传 'NEED_MANUAL' 时只列异常单
   */
  async loadOrders(status) {
    this.setData({ isLoading: true });

    const payload = { limit: 50 };
    if (status) payload.status = status;

    try {
      const res = await wx.cloud.callFunction({
        name: 'wxpayFunctions',
        data: { type: 'order_list_admin', data: payload },
      });

      const result = (res && res.result) || {};
      if (!result.success) {
        if (result.code === 'FORBIDDEN') {
          this.setData({ forbidden: true, orders: [], isLoading: false });
          return;
        }
        throw new Error(result.message || '加载失败');
      }

      this.setData({
        orders: (result.orders || []).map(formatOrder),
        needManualCount: Number(result.needManualCount) || 0,
        showNeedManual: status === 'NEED_MANUAL',
        forbidden: false,
        isLoading: false,
      });
    } catch (err) {
      console.error('加载订单失败', err);
      wx.showToast({ title: err.message || '加载失败', icon: 'none' });
      this.setData({ isLoading: false });
    }
  },

  /**
   * 在「全部订单」与「异常单」之间切换
   */
  toggleNeedManual() {
    this.loadOrders(this.data.showNeedManual ? '' : 'NEED_MANUAL');
  },

  /**
   * 查看订单详情
   */
  viewOrderDetail(e) {
    const orderId = e.currentTarget.dataset.id;
    if (!orderId) return;
    wx.navigateTo({ url: `/pages/order/detail/index?id=${orderId}` });
  },

  /**
   * 发货：PAID -> SHIPPED
   */
  shipOrder(e) {
    const orderId = e.currentTarget.dataset.id;
    if (!orderId || this.data.shippingId) return;

    wx.showModal({
      title: '确认发货',
      content: '确认该订单已出库配送？发货后用户端会显示「待收货」。',
      success: async (res) => {
        if (!res.confirm) return;

        this.setData({ shippingId: orderId });
        wx.showLoading({ title: '提交中', mask: true });

        try {
          const result = await wx.cloud.callFunction({
            name: 'wxpayFunctions',
            data: { type: 'order_ship', data: { orderId } },
          });
          const payload = (result && result.result) || {};
          if (!payload.success) throw new Error(payload.message || '发货失败');

          wx.hideLoading();
          wx.showToast({ title: '已发货', icon: 'success' });
          this.loadOrders(this.data.showNeedManual ? 'NEED_MANUAL' : '');
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: err.message || '发货失败', icon: 'none' });
        } finally {
          this.setData({ shippingId: '' });
        }
      },
    });
  },

  /**
   * 电话联系收货人
   */
  callBuyer(e) {
    const phone = e.currentTarget.dataset.phone;
    if (!phone) return;
    wx.makePhoneCall({ phoneNumber: String(phone) });
  },
});
