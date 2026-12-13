// pages/category/category.js
import { searchProducts, getProductList } from '../../services/product';
import { getCategoryList } from '../../services/category';
import { addToCart } from '../../services/cart';
import { refreshCartBadge } from '../../utils/tabbar';

Page({
  data: {
    title: '商品列表',
    keyword: '',
    fallbackCat: '',
    products: [],
    page: 1,
    pageSize: 20,
    isLoading: false,
    hasMore: true,
    adding: false,
  },

  onLoad(options) {
    const title = options.title ? decodeURIComponent(options.title) : '商品列表';
    const keyword = options.kw ? decodeURIComponent(options.kw) : '';
    const fallbackCat = options.cat ? decodeURIComponent(options.cat) : '';
    this.setData({ title, keyword, fallbackCat });
    wx.setNavigationBarTitle({ title });
    this.loadProducts(true);
  },

  onShow() {
    refreshCartBadge();
  },

  /**
   * 按分类名兜底：后台分类名可能与关键词不一致
   */
  async queryByCategoryName(page) {
    if (!this.data.fallbackCat) return [];
    const cats = await getCategoryList();
    const hit = (cats || []).find(
      (c) => c.name && (c.name.includes(this.data.fallbackCat) || this.data.fallbackCat.includes(c.name))
    );
    if (!hit) return [];
    const list = await getProductList({
      pageNum: page,
      pageSize: this.data.pageSize,
      category: hit._id,
    });
    return list || [];
  },

  async loadProducts(isRefresh = false) {
    if (this.data.isLoading || (!isRefresh && !this.data.hasMore)) return;

    this.setData({ isLoading: true });
    try {
      const page = isRefresh ? 1 : this.data.page;
      let list;

      if (this.data.keyword) {
        list = await searchProducts(this.data.keyword, {
          page,
          pageSize: this.data.pageSize,
        });
        // 关键词搜不到时，退回按分类名查询
        if ((!list || list.length === 0) && page === 1) {
          list = await this.queryByCategoryName(page);
        }
      } else {
        list = await getProductList({ pageNum: page, pageSize: this.data.pageSize });
      }

      list = list || [];
      this.setData({
        products: isRefresh ? list : [...this.data.products, ...list],
        page: page + 1,
        hasMore: list.length === this.data.pageSize,
      });
    } catch (error) {
      console.error('加载商品失败', error);
      wx.showToast({ title: '加载失败，请重试', icon: 'none' });
    } finally {
      this.setData({ isLoading: false });
      if (isRefresh) wx.stopPullDownRefresh();
    }
  },

  onPullDownRefresh() {
    this.loadProducts(true);
  },

  onReachBottom() {
    this.loadProducts();
  },

  async onAddCart(e) {
    if (this.data.adding) return;
    const id = e.currentTarget.dataset.id;
    const product = this.data.products.find((p) => p._id === id);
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

  onProductTap(e) {
    const id = e.currentTarget.dataset.id;
    const product = this.data.products.find((p) => p._id === id);
    if (!product) return;
    wx.setStorageSync('directBuyItem', {
      productId: product._id,
      name: product.name,
      price: product.price,
      coverUrl: product.coverUrl,
      count: 1,
    });
    wx.navigateTo({ url: '/pages/checkout/checkout?directBuy=1' });
  },

  goHome() {
    wx.switchTab({ url: '/pages/index/index' });
  },

  onShareAppMessage() {
    return {
      title: `校园送水 · ${this.data.title}`,
      path: `/pages/category/category?title=${encodeURIComponent(this.data.title)}&kw=${encodeURIComponent(this.data.keyword)}`,
    };
  },
});
