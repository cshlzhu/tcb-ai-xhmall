// pages/category/category.js
import { searchProducts, getProductList, getProductsByType } from '../../services/product';
import { getCategoryList } from '../../services/category';
import { addToCart } from '../../services/cart';
import { refreshCartBadge } from '../../utils/tabbar';

Page({
  data: {
    title: '商品列表',
    // 左侧类型页签，与首页分类入口保持一致
    typeTabs: [
      { type: 'drinks', name: '饮品', kw: '饮料', cat: '外卖饮料' },
      { type: 'snacks', name: '零食', kw: '零食', cat: '零食' },
      { type: 'daily', name: '日用品', kw: '日用', cat: '日用品' },
    ],
    type: '',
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
    const type = options.type ? decodeURIComponent(options.type) : '';
    this.setData({ title, keyword, fallbackCat, type });
    wx.setNavigationBarTitle({ title });
    this.loadProducts(true);
  },

  /**
   * 左侧类型页签切换：更新筛选条件并重新加载右侧商品
   */
  onTypeTap(e) {
    const { type, title, kw, cat } = e.currentTarget.dataset;
    if (type === this.data.type) return;
    this.setData({
      type,
      title,
      keyword: kw || '',
      fallbackCat: cat || '',
      products: [],
      page: 1,
      hasMore: true,
      isLoading: false,
    });
    wx.setNavigationBarTitle({ title });
    this.loadProducts(true);
  },

  onShow() {
    refreshCartBadge();
  },

  /**
   * 按分类名兜底：后台分类名可能与关键词不一致
   */
  async queryByCategoryName(page, cat) {
    if (!cat) return [];
    const cats = await getCategoryList();
    const hit = (cats || []).find(
      (c) => c.name && (c.name.includes(cat) || cat.includes(c.name))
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

    // 记录本次请求序号，切换页签后忽略旧请求结果，避免商品串类
    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;

    // 锁定当前筛选条件快照，后续即使页签切换也不影响本次判断
    const { type, keyword, fallbackCat } = this.data;
    this.setData({ isLoading: true });
    try {
      const page = isRefresh ? 1 : this.data.page;
      let list;

      if (type) {
        // 首页分类入口：严格按商品 type 字段筛选
        list = await getProductsByType(type, {
          page,
          pageSize: this.data.pageSize,
        });
      } else if (keyword) {
        list = await searchProducts(keyword, {
          page,
          pageSize: this.data.pageSize,
        });
        // 关键词搜不到时，退回按分类名查询
        if ((!list || list.length === 0) && page === 1 && fallbackCat) {
          list = await this.queryByCategoryName(page, fallbackCat);
        }
      } else {
        list = await getProductList({ pageNum: page, pageSize: this.data.pageSize });
      }

      if (seq !== this._loadSeq) return; // 已切换到其他页签，丢弃旧结果

      list = list || [];
      this.setData({
        products: isRefresh ? list : [...this.data.products, ...list],
        page: page + 1,
        hasMore: list.length === this.data.pageSize,
      });
    } catch (error) {
      if (seq !== this._loadSeq) return;
      console.error('加载商品失败', error);
      wx.showToast({ title: '加载失败，请重试', icon: 'none' });
    } finally {
      if (seq === this._loadSeq) {
        this.setData({ isLoading: false });
        if (isRefresh) wx.stopPullDownRefresh();
      }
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
      path: `/pages/category/category?title=${encodeURIComponent(this.data.title)}&type=${encodeURIComponent(this.data.type)}&kw=${encodeURIComponent(this.data.keyword)}`,
    };
  },
});
