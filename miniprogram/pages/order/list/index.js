// pages/order/list/index.js
import { ORDER_TABS, formatOrder } from '../../../utils/order';

const PAID_STATUS = ['PAID', 'SHIPPED', 'FINISHED'];

Page({
  /**
   * 页面的初始数据
   */
  data: {
    orders: [],
    isLoading: true,
    tabs: ORDER_TABS.map((tab) => tab.label),
    activeTab: 0,
  },

  /**
   * 生命周期函数--监听页面加载
   */
  onLoad: function(options) {
    // 支持 ?tab=2 直接定位到某个状态
    if (options.tab !== undefined) {
      const tab = parseInt(options.tab, 10);
      if (!isNaN(tab) && tab >= 0 && tab < this.data.tabs.length) {
        this.setData({ activeTab: tab });
      }
    }
  },

  onShow: function() {
    this.loadOrders();
  },

  /**
   * 加载订单列表（走云函数，避免前端拼 _openid 查询）
   */
  async loadOrders() {
    this.setData({ isLoading: true });
    const status = ORDER_TABS[this.data.activeTab].status;

    try {
      const res = await wx.cloud.callFunction({
        name: 'wxpayFunctions',
        data: {
          type: 'order_list_mine',
          data: status ? { status } : {},
        },
      });

      const result = (res && res.result) || {};
      if (!result.success) {
        throw new Error(result.message || '获取订单失败');
      }

      this.setData({
        orders: (result.orders || []).map(formatOrder),
        isLoading: false,
      });
    } catch (err) {
      console.error('获取订单列表失败', err);
      wx.showToast({ title: err.message || '获取订单失败', icon: 'none' });
      this.setData({ isLoading: false });
    }
  },

  /**
   * 切换标签
   */
  onTabChange: function(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (index === this.data.activeTab) return;
    this.setData({ activeTab: index }, () => {
      this.loadOrders();
    });
  },

  /**
   * 查看订单详情
   */
  viewOrderDetail: function(e) {
    const orderId = e.currentTarget.dataset.id;
    wx.navigateTo({
      url: `/pages/order/detail/index?id=${orderId}`,
    });
  },

  /**
   * 继续支付：复用原订单号重新拉起支付，不新建订单
   */
  async continuePay(e) {
    const orderId = e.currentTarget.dataset.id;
    if (!orderId) return;

    wx.showLoading({ title: '正在获取支付信息', mask: true });

    try {
      const res = await wx.cloud.callFunction({
        name: 'wxpayFunctions',
        data: { type: 'order_repay', data: { orderId } },
      });
      const result = (res && res.result) || {};
      if (!result.success) {
        throw new Error(result.message || '获取支付参数失败');
      }

      wx.hideLoading();
      await this.requestPayment(result.payment);
      wx.showToast({ title: '支付成功', icon: 'success' });
      await this.waitForPaid(orderId);
      this.loadOrders();
    } catch (err) {
      wx.hideLoading();
      const cancelled = String((err && err.errMsg) || '').includes('cancel');
      wx.showToast({ title: cancelled ? '已取消支付' : err.message || '支付失败', icon: 'none' });
      if (!cancelled) this.loadOrders();
    }
  },

  /**
   * 确认收货
   */
  confirmReceive(e) {
    const orderId = e.currentTarget.dataset.id;
    if (!orderId) return;

    wx.showModal({
      title: '确认收货',
      content: '确认已收到商品吗？',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中', mask: true });
        try {
          const result = await wx.cloud.callFunction({
            name: 'wxpayFunctions',
            data: { type: 'order_confirm', data: { orderId } },
          });
          const payload = (result && result.result) || {};
          if (!payload.success) throw new Error(payload.message || '确认收货失败');
          wx.hideLoading();
          wx.showToast({ title: '已确认收货', icon: 'success' });
          this.loadOrders();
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

  onShareAppMessage() {
    return {
      title: '校园商城 · 我的订单',
      path: '/pages/order/list/index',
    };
  },

  /**
   * 下拉刷新
   */
  onPullDownRefresh: function() {
    this.loadOrders().then(() => wx.stopPullDownRefresh());
  },
});
