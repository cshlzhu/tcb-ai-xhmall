// 导入服务
import { getProductList } from '../../services/product';
import { addToCart } from '../../services/cart';
import { refreshCartBadge } from '../../utils/tabbar';

Page({
  data: {
    heroImage: '/images/home/hero-water.jpg',
    // 分类入口：kw 用于关键词搜索，cat 为分类名兜底（后台分类名可能不同）
    catCards: [
      { key: 'drinks', name: '饮品', kw: '饮料', cat: '饮品', image: '/images/home/cat-drinks.jpg' },
      { key: 'snacks', name: '零食', kw: '零食', cat: '零食', image: '/images/home/cat-snacks.jpg' },
      { key: 'daily', name: '日用品', kw: '日用', cat: '日用品', image: '/images/home/cat-daily.jpg' },
    ],
    productList: [],
    pageSize: 10,
    pageNum: 1,
    isLoading: false,
    hasMore: true,
    adding: false,
  },

  onLoad: function () {
    this.loadAllData();
  },

  onShow: function () {
    refreshCartBadge();
  },

  /**
   * 加载首页数据
   */
  async loadAllData() {
    wx.showLoading({ title: '加载中' });
    try {
      await this.loadProductData(true);
    } catch (error) {
      console.error('加载数据失败:', error);
      wx.showToast({ title: '加载数据失败', icon: 'none' });
    } finally {
      wx.hideLoading();
    }
  },

  /**
   * 加载商品数据
   */
  async loadProductData(isRefresh = false) {
    if (this.data.isLoading || (!isRefresh && !this.data.hasMore)) {
      return;
    }

    this.setData({ isLoading: true });

    try {
      const pageNum = isRefresh ? 1 : this.data.pageNum;
      const result = await getProductList({
        pageNum,
        pageSize: this.data.pageSize,
      });

      const newList = isRefresh ? result : [...this.data.productList, ...result];

      this.setData({
        productList: newList,
        pageNum: pageNum + 1,
        hasMore: result.length === this.data.pageSize,
      });
    } catch (error) {
      console.error('加载商品失败:', error);
      wx.showToast({ title: '加载商品失败', icon: 'none' });
    } finally {
      this.setData({ isLoading: false });
      if (isRefresh) {
        wx.stopPullDownRefresh();
      }
    }
  },

  onPullDownRefresh: function () {
    this.loadAllData();
  },

  onReachBottom: function () {
    this.loadProductData();
  },

  /**
   * 立即订水 → 订水专区
   */
  goWaterZone() {
    wx.navigateTo({
      url: `/pages/category/category?title=${encodeURIComponent('订水专区')}&kw=${encodeURIComponent('水')}`,
    });
  },

  /**
   * 分类入口
   */
  onCategoryTap(e) {
    const { kw, title, cat } = e.currentTarget.dataset;
    if (!kw) return;
    wx.navigateTo({
      url: `/pages/category/category?title=${encodeURIComponent(title)}&kw=${encodeURIComponent(kw)}&cat=${encodeURIComponent(cat || '')}`,
    });
  },

  /**
   * 加入购物车
   */
  async onAddCart(e) {
    if (this.data.adding) return;
    const id = e.currentTarget.dataset.id;
    const product = this.data.productList.find((p) => p._id === id);
    if (!product) {
      wx.showToast({ title: '商品信息错误', icon: 'none' });
      return;
    }

    this.setData({ adding: true });
    try {
      await addToCart(product, 1);
      wx.showToast({ title: '已加入购物车', icon: 'none' });
      refreshCartBadge();
    } catch (error) {
      wx.showToast({ title: '加入失败，请重试', icon: 'none' });
    } finally {
      this.setData({ adding: false });
    }
  },

  /**
   * 点击商品 → 直接购买（数量 1）
   */
  onProductTap(e) {
    const id = e.currentTarget.dataset.id;
    const product = this.data.productList.find((p) => p._id === id);
    if (!product) {
      wx.showToast({ title: '商品信息错误', icon: 'none' });
      return;
    }
    wx.setStorageSync('directBuyItem', {
      productId: product._id,
      name: product.name,
      price: product.price,
      coverUrl: product.coverUrl,
      count: 1,
    });
    wx.navigateTo({ url: '/pages/checkout/checkout?directBuy=1' });
  },

  onCouponTap() {
    wx.showToast({ title: '优惠券功能即将上线', icon: 'none' });
  },

  goToSearch() {
    wx.navigateTo({ url: '/pages/search/search' });
  },

  onShareAppMessage() {
    return {
      title: '校园送水 · 宿舍订水 30 分钟送达',
      path: '/pages/index/index',
    };
  },
});
