// pages/order/detail/index.js
import { formatOrder, buildStatusSteps } from '../../../utils/order';

const PAID_STATUS = ['PAID', 'SHIPPED', 'FINISHED'];

Page({
  /**
   * 页面的初始数据
   */
  data: {
    orderId: '',
    order: null,
    isLoading: true,
    statusSteps: [],
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: function(options) {
    if (!options.id) {
      wx.showToast({ title: '订单ID不存在', icon: 'none' });
      setTimeout(() => wx.navigateBack(), 1500);
      return;
    }
    this.setData({ orderId: options.id });
    this.loadOrderDetail();
  },

  onShow: function() {
    // 从支付流程返回时刷新状态
    if (this.data.orderId) this.loadOrderDetail();
  },

  /**
   * 加载订单详情（云函数校验归属，避免越权读取）
   */
  async loadOrderDetail() {
    this.setData({ isLoading: true });

    try {
      const res = await wx.cloud.callFunction({
        name: 'wxpayFunctions',
        data: { type: 'order_get', data: { orderId: this.data.orderId } },
      });

      const result = (res && res.result) || {};
      if (!result.success || !result.order) {
        throw new Error(result.message || '订单不存在');
      }

      const order = formatOrder(result.order);
      this.setData({
        order,
        statusSteps: buildStatusSteps(order),
        isLoading: false,
      });
    } catch (err) {
      console.error('获取订单详情失败', err);
      wx.showToast({ title: err.message || '获取订单详情失败', icon: 'none' });
      this.setData({ isLoading: false, order: null });
    }
  },

  /**
   * 复制订单号
   */
  copyOrderId: function() {
    const order = this.data.order;
    if (!order) return;
    wx.setClipboardData({
      data: order.outTradeNo || order._id,
      success: () => wx.showToast({ title: '复制成功', icon: 'success' }),
    });
  },

  /**
   * 继续支付：复用原商户单号，不新建订单
   */
  async continuePay() {
    const order = this.data.order;
    if (!order || order.status !== 'NOTPAY') return;

    wx.showLoading({ title: '正在获取支付信息', mask: true });

    try {
      const res = await wx.cloud.callFunction({
        name: 'wxpayFunctions',
        data: { type: 'order_repay', data: { orderId: order._id } },
      });
      const result = (res && res.result) || {};
      if (!result.success) {
        throw new Error(result.message || '获取支付参数失败');
      }

      wx.hideLoading();
      await this.requestPayment(result.payment);
      wx.showToast({ title: '支付成功', icon: 'success' });
      await this.waitForPaid(order._id);
      this.loadOrderDetail();
    } catch (err) {
      wx.hideLoading();
      const cancelled = String((err && err.errMsg) || '').includes('cancel');
      wx.showToast({ title: cancelled ? '已取消支付' : err.message || '支付失败', icon: 'none' });
      if (!cancelled) this.loadOrderDetail();
    }
  },

  /**
   * 确认收货
   */
  confirmReceive: function() {
    const order = this.data.order;
    if (!order || order.status !== 'SHIPPED') return;

    wx.showModal({
      title: '确认收货',
      content: '确认已收到商品吗？',
      success: async (res) => {
        if (!res.confirm) return;

        wx.showLoading({ title: '处理中', mask: true });
        try {
          const result = await wx.cloud.callFunction({
            name: 'wxpayFunctions',
            data: { type: 'order_confirm', data: { orderId: order._id } },
          });
          const payload = (result && result.result) || {};
          if (!payload.success) throw new Error(payload.message || '确认收货失败');

          wx.hideLoading();
          wx.showToast({ title: '确认收货成功', icon: 'success' });
          this.loadOrderDetail();
        } catch (err) {
          wx.hideLoading();
          wx.showToast({ title: err.message || '确认收货失败', icon: 'none' });
        }
      },
    });
  },

  /**
   * 调起微信支付
   * @param {Object} payment
   * @returns {Promise<void>}
   */
  requestPayment(payment) {
    return new Promise((resolve, reject) => {
      if (!payment || !payment.package || !payment.paySign) {
        reject(new Error('支付参数缺失，请稍后重试'));
        return;
      }
      wx.requestPayment({
        timeStamp: payment.timeStamp,
        nonceStr: payment.nonceStr,
        package: payment.package,
        signType: payment.signType || 'RSA',
        paySign: payment.paySign,
        success: resolve,
        fail: reject,
      });
    });
  },

  /**
   * 等待支付回调落库
   * @param {string} orderId
   */
  async waitForPaid(orderId) {
    for (let i = 0; i < 5; i += 1) {
      try {
        const res = await wx.cloud.callFunction({
          name: 'wxpayFunctions',
          data: { type: 'order_get', data: { orderId } },
        });
        const order = res.result && res.result.order;
        if (order && PAID_STATUS.includes(order.status)) return true;
      } catch (err) {
        console.error('查询支付结果失败', err);
      }
      await new Promise((r) => setTimeout(r, 800));
    }
    return false;
  },

  navigateBack() {
    wx.navigateBack({
      fail: () => wx.redirectTo({ url: '/pages/order/list/index' }),
    });
  },

  onShareAppMessage() {
    return {
      title: '校园商城 · 我的订单',
      path: `/pages/order/detail/index?id=${this.data.orderId}`,
    };
  },

  /**
   * 下拉刷新
   */
  onPullDownRefresh: function() {
    this.loadOrderDetail().then(() => wx.stopPullDownRefresh());
  },
});
