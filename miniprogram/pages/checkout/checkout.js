// pages/checkout/checkout.js
//
// 下单流程（重构后）：
// 1. 前端只提交 productId + count，金额由云函数按商品现价重算
// 2. 云函数统一落单 + 统一下单，返回 wx.requestPayment 所需参数
// 3. 支付成功后以服务端回调为准，前端轮询订单状态，不再自行判定"已支付"

const DEFAULT_RULES = { deliveryFee: 200, freeDeliveryThreshold: 1990, minGoodsAmount: 500 };

Page({
  data: {
    checkoutItems: [],
    address: null,
    addressName: '',
    addressPhone: '',
    addressDetail: '',
    totalPrice: '0.00',
    deliveryFee: '0.00',
    finalPrice: '0.00',
    remark: '',
    isLoading: true,
    isSubmitting: false,
    directBuy: false, // 是否为直接购买模式
    minGoodsAmountText: '0.00',
  },

  onLoad: function(options) {
    this.setData({ isLoading: true, directBuy: !!options.directBuy });
    this.rules = { ...DEFAULT_RULES };
    this.loadRules().then(() => {
      const address = wx.getStorageSync('selectedAddress');
      if (address) this.applyAddress(address);

      if (options.directBuy) {
        this.loadDirectBuyItem();
      } else {
        this.getSelectedCartItems();
      }
    });
  },

  /**
   * 地址落盘并生成展示字段，兼容微信地址簿与自建校园地址
   * @param {Object} raw
   */
  applyAddress(raw) {
    if (!raw) return;
    const detail = [
      raw.campus,
      raw.building,
      raw.room,
      raw.detail || raw.detailInfo,
    ]
      .filter(Boolean)
      .join(' ');

    this.setData({
      address: raw,
      addressName: raw.name || raw.userName || '',
      addressPhone: raw.phone || raw.telNumber || '',
      addressDetail: detail,
    });
    wx.setStorageSync('selectedAddress', raw);
  },

  /**
   * 从地址页选择完返回时回填
   */
  onShow() {
    const selected = wx.getStorageSync('selectedAddress');
    if (selected && (!this.data.address || selected._id !== (this.data.address._id || ''))) {
      this.applyAddress(selected);
    }
  },

  /**
   * 读取配送规则（config/app），读不到就用默认值
   */
  async loadRules() {
    try {
      const res = await wx.cloud.database().collection('config').doc('app').get();
      const cfg = res.data || {};
      this.rules = {
        deliveryFee: Number.isFinite(cfg.deliveryFee) ? cfg.deliveryFee : DEFAULT_RULES.deliveryFee,
        freeDeliveryThreshold: Number.isFinite(cfg.freeDeliveryThreshold)
          ? cfg.freeDeliveryThreshold
          : DEFAULT_RULES.freeDeliveryThreshold,
        minGoodsAmount: Number.isFinite(cfg.minGoodsAmount) ? cfg.minGoodsAmount : DEFAULT_RULES.minGoodsAmount,
      };
    } catch (err) {
      // 配置不存在时用默认规则，不影响下单
      this.rules = { ...DEFAULT_RULES };
    }
    this.setData({ minGoodsAmountText: (this.rules.minGoodsAmount / 100).toFixed(2) });
  },

  /**
   * 直接购买模式：从缓存加载商品
   */
  loadDirectBuyItem: function() {
    const item = wx.getStorageSync('directBuyItem');
    if (!item || !(item.productId || item._id)) {
      wx.showToast({
        title: '商品信息丢失',
        icon: 'none',
        success: () => {
          setTimeout(() => {
            wx.navigateBack();
          }, 1500);
        },
      });
      return;
    }

    const checkoutItem = {
      _id: item._id || undefined,
      productId: item.productId || item._id,
      name: item.name,
      price: item.price,
      coverUrl: item.coverUrl,
      count: item.count || 1,
    };

    this.setData({
      checkoutItems: [checkoutItem],
      isLoading: false,
    });
    this.calculateAmount([checkoutItem]);
  },

  /**
   * 获取购物车中选中的商品
   * 数据权限为「仅创建者可读写」，不需要再按 _openid 过滤
   */
  getSelectedCartItems: function() {
    const db = wx.cloud.database();

    db.collection('cart')
      .where({ selected: true })
      .get()
      .then((res) => {
        const checkoutItems = (res.data || []).filter((item) => item.productId);

        if (checkoutItems.length === 0) {
          wx.showToast({
            title: '请先选择商品',
            icon: 'none',
            success: () => {
              setTimeout(() => {
                wx.navigateBack();
              }, 1500);
            },
          });
          return;
        }

        this.setData({ checkoutItems, isLoading: false });
        this.calculateAmount(checkoutItems);
      })
      .catch((err) => {
        console.error('获取购物车选中商品失败', err);
        wx.showToast({ title: '获取商品信息失败', icon: 'none' });
        this.setData({ isLoading: false });
      });
  },

  /**
   * 本地估算金额，仅用于下单前展示，最终以云函数返回为准
   * @param {Array} items
   */
  calculateAmount(items) {
    const goodsAmount = items.reduce((sum, item) => sum + Math.round(Number(item.price) * 100) * item.count, 0);
    const deliveryFee = goodsAmount >= this.rules.freeDeliveryThreshold ? 0 : this.rules.deliveryFee;

    this.setData({
      totalPrice: (goodsAmount / 100).toFixed(2),
      deliveryFee: (deliveryFee / 100).toFixed(2),
      finalPrice: ((goodsAmount + deliveryFee) / 100).toFixed(2),
    });
  },

  /**
   * 选择收货地址：优先自建校园地址簿，不可用时回退微信地址簿
   */
  chooseAddress: function() {
    wx.navigateTo({
      url: '/pages/address/address?select=1',
      fail: () => {
        wx.chooseAddress({
          success: (res) => {
            this.applyAddress(res);
          },
          fail: (err) => {
            if (err.errMsg !== 'chooseAddress:fail cancel') {
              wx.showModal({
                title: '提示',
                content: '获取地址失败，请检查是否授予了地址权限',
                showCancel: false,
              });
            }
          },
        });
      },
    });
  },

  /**
   * 备注输入事件处理
   */
  onRemarkInput: function(e) {
    this.setData({ remark: e.detail.value });
  },

  onShareAppMessage() {
    return {
      title: '校园商城 · 桶装水配送到宿舍',
      path: '/pages/index/index',
    };
  },

  /**
   * 调起微信支付
   * @param {Object} payment 云函数返回的支付参数
   * @returns {Promise<void>}
   */
  requestPayment(payment) {
    return new Promise((resolve, reject) => {
      if (!payment || !payment.package || !payment.paySign) {
        reject({ errMsg: '支付参数缺失，请稍后重试' });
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
   * 轮询订单状态，等待支付回调落库（回调可能有 1-3 秒延迟）
   * @param {string} orderId
   * @returns {Promise<boolean>}
   */
  async waitForPaid(orderId) {
    const paidStatus = ['PAID', 'SHIPPED', 'FINISHED'];
    for (let i = 0; i < 6; i += 1) {
      try {
        const res = await wx.cloud.callFunction({
          name: 'wxpayFunctions',
          data: { type: 'order_get', data: { orderId } },
        });
        const order = res.result && res.result.order;
        if (order && paidStatus.includes(order.status)) return true;
      } catch (err) {
        console.error('查询支付结果失败', err);
      }
      await new Promise((r) => setTimeout(r, 800));
    }
    return false;
  },

  /**
   * 提交订单并支付
   */
  submitOrder: async function() {
    if (this.data.isSubmitting) return;

    if (!this.data.address) {
      wx.showToast({ title: '请先选择收货地址', icon: 'none' });
      return;
    }

    if (this.data.checkoutItems.length === 0) {
      wx.showToast({ title: '请选择商品', icon: 'none' });
      return;
    }

    // 只提交商品标识与数量，金额交给服务端计算
    const items = this.data.checkoutItems
      .map((item) => ({ productId: item.productId || item._id, count: item.count }))
      .filter((item) => item.productId && item.count > 0);

    if (items.length === 0) {
      wx.showToast({ title: '商品信息异常，请重新选择', icon: 'none' });
      return;
    }

    const cartItemIds = this.data.directBuy
      ? []
      : this.data.checkoutItems.map((item) => item._id).filter(Boolean);

    this.setData({ isSubmitting: true });
    wx.showLoading({ title: '正在创建订单', mask: true });

    let created = null;
    try {
      const res = await wx.cloud.callFunction({
        name: 'wxpayFunctions',
        data: {
          type: 'order_create',
          data: {
            items,
            address: this.data.address,
            remark: this.data.remark,
            cartItemIds,
          },
        },
      });

      const result = (res && res.result) || {};
      if (!result.success) {
        throw new Error(result.message || '下单失败');
      }
      created = result;
    } catch (err) {
      wx.hideLoading();
      this.setData({ isSubmitting: false });
      wx.showModal({
        title: '下单失败',
        content: err.message || '请稍后重试',
        showCancel: false,
      });
      return;
    }

    wx.hideLoading();

    // 1) 拉起支付
    try {
      await this.requestPayment(created.payment);
    } catch (err) {
      this.setData({ isSubmitting: false });
      const cancelled = String((err && err.errMsg) || '').includes('cancel');
      wx.showToast({ title: cancelled ? '已取消支付' : '支付未完成', icon: 'none' });
      setTimeout(() => {
        wx.redirectTo({ url: `/pages/order/detail/index?id=${created.orderId}` });
      }, 1200);
      return;
    }

    // 2) 以服务端回调为准，轮询确认
    wx.showLoading({ title: '确认支付结果', mask: true });
    const paid = await this.waitForPaid(created.orderId);
    wx.hideLoading();
    this.setData({ isSubmitting: false });

    wx.showToast({
      title: paid ? '支付成功' : '支付结果确认中',
      icon: paid ? 'success' : 'none',
    });

    setTimeout(() => {
      wx.redirectTo({ url: `/pages/order/detail/index?id=${created.orderId}` });
    }, 1000);
  },
});
