// 导入服务
import { refreshCartBadge } from '../../utils/tabbar';

Page({
  data: {
    heroImage: '/images/home/hero-water.jpg',
    // 分类入口：type 对应商品上的 type 字段，kw/cat 为旧版关键词兜底
    catCards: [
      {
        key: 'drinks',
        name: '饮品',
        type: 'drinks',
        kw: '饮料',
        cat: '外卖饮料',
        image: '/images/home/cat-drinks.jpg',
      },
      {
        key: 'snacks',
        name: '零食',
        type: 'snacks',
        kw: '零食',
        cat: '零食',
        image: '/images/home/cat-snacks.jpg',
      },
      {
        key: 'daily',
        name: '日用品',
        type: 'daily',
        kw: '日用',
        cat: '日用品',
        image: '/images/home/cat-daily.jpg',
      },
    ],
  },

  onShow: function () {
    refreshCartBadge();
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
   * 分类入口：整张卡片可点击，按 type 进入对应商品列表
   */
  onCategoryTap(e) {
    const { type, title, kw, cat } = e.currentTarget.dataset;
    if (!type) return;
    wx.navigateTo({
      url: `/pages/category/category?title=${encodeURIComponent(title)}&type=${encodeURIComponent(type)}&kw=${encodeURIComponent(kw || '')}&cat=${encodeURIComponent(cat || '')}`,
    });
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
