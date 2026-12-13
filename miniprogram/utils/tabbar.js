/**
 * 底部导航辅助：购物车角标
 */
import { getCartList } from '../services/cart';

export const CART_TAB_INDEX = 2;

export const refreshCartBadge = async () => {
  try {
    const list = await getCartList();
    const count = (list || []).reduce((sum, item) => sum + (item.count || 0), 0);
    if (count > 0) {
      wx.setTabBarBadge({
        index: CART_TAB_INDEX,
        text: count > 99 ? '99+' : String(count),
      });
    } else {
      wx.removeTabBarBadge({ index: CART_TAB_INDEX });
    }
  } catch (error) {
    // 未登录 / 云开发未就绪时静默跳过
    console.warn('刷新购物车角标失败', error);
  }
};
