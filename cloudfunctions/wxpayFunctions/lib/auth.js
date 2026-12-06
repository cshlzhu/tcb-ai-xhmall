/**
 * 身份与权限
 *
 * 一律以云函数上下文的 OPENID 为准，绝不接受客户端传入的 openid
 * （旧实现 check_admin 允许前端传 openid，等于可以自封管理员）。
 */
const cloud = require('wx-server-sdk');

/**
 * 当前调用者 openid
 * @returns {string}
 */
function getOpenId() {
  const ctx = cloud.getWXContext() || {};
  return ctx.OPENID || '';
}

/**
 * 判断某个 openid 是否为管理员（admins 集合存在记录）
 * @param {string} openid
 * @returns {Promise<boolean>}
 */
async function isAdmin(openid) {
  if (!openid) return false;
  try {
    const db = cloud.database();
    const res = await db.collection('admins').where({ openid }).count();
    return !!res && res.total > 0;
  } catch (err) {
    // admins 集合不存在或查询异常时按无权限处理（fail closed）
    console.error('[auth] 管理员校验失败', { message: err && err.message });
    return false;
  }
}

/**
 * 要求当前调用者是管理员，否则抛出 FORBIDDEN
 * @returns {Promise<string>} 管理员 openid
 */
async function requireAdmin() {
  const openid = getOpenId();
  if (!openid) {
    const err = new Error('未获取到用户身份');
    err.code = 'FORBIDDEN';
    throw err;
  }
  const ok = await isAdmin(openid);
  if (!ok) {
    const err = new Error('无管理员权限');
    err.code = 'FORBIDDEN';
    throw err;
  }
  return openid;
}

module.exports = { getOpenId, isAdmin, requireAdmin };
