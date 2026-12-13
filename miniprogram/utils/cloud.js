/**
 * wxpayFunctions 云函数统一调用
 *
 * 为什么需要这一层：
 * 1. wx.cloud.callFunction 失败时抛的是 { errMsg, errCode }，没有 message，
 *    页面里写 err.message 只会得到 undefined，最后只能弹一句看不出原因的兜底文案。
 * 2. 云函数存在新旧两种返回体：
 *    - 新版：{ success: true, ... } / { success: false, code, message }
 *    - 旧版（未重新部署时）：对未知 type 返回 { code: -1, msg: 'Unimplemented method' }
 *    旧返回体没有 success / message，前端会误报成「获取订单失败」。
 * 这里把两种情况都翻译成带 code 的 Error，页面直接用 err.message 展示。
 */

/**
 * @param {string} message
 * @param {string} code
 * @returns {Error}
 */
function buildError(message, code) {
  const err = new Error(message);
  err.code = code || 'CLOUD_CALL_FAILED';
  return err;
}

/**
 * 调用 wxpayFunctions 并返回 payload（已确认 success === true）
 * @param {string} type 业务方法名，如 order_list_mine
 * @param {Object} [data] 业务参数
 * @returns {Promise<Object>}
 */
export async function callWxpayFunction(type, data = {}) {
  if (!wx.cloud || typeof wx.cloud.callFunction !== 'function') {
    throw buildError('云开发未初始化，请重启小程序后再试', 'CLOUD_NOT_READY');
  }

  let res;
  try {
    res = await wx.cloud.callFunction({
      name: 'wxpayFunctions',
      data: { type, data },
    });
  } catch (raw) {
    console.error('[cloud] 调用 wxpayFunctions 失败', type, raw);
    const detail = String((raw && (raw.errMsg || raw.message)) || '');
    if (/-501000|FUNCTION_NOT_FOUND|function not found|not exist/i.test(detail)) {
      throw buildError('订单服务未部署，请先部署 wxpayFunctions 云函数', 'FUNCTION_NOT_DEPLOYED');
    }
    throw buildError(`订单服务调用失败，请稍后重试${detail ? `（${detail}）` : ''}`, 'FUNCTION_CALL_FAILED');
  }

  const result = (res && res.result) || {};

  if (result.success === true) return result;

  // 旧版云函数：{ code: -1, msg: 'Unimplemented method' }
  if (result.success === undefined && /unimplemented/i.test(String(result.msg || ''))) {
    throw buildError('订单服务版本过旧，请重新部署 wxpayFunctions 云函数', 'FUNCTION_OUTDATED');
  }

  const message = result.message || result.msg || '';
  throw buildError(message || '订单服务返回异常，请稍后重试', result.code || 'SERVICE_ERROR');
}

export default { callWxpayFunction };
