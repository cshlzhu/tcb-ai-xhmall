/**
 * cloudbase_module 子模块调用封装
 *
 * 云开发微信支付模板把 wxpay_* 方法注册在 cloudbase_module 云函数里，
 * 这里统一处理调用与错误码，避免每个封装文件重复判断。
 */
const cloud = require('wx-server-sdk');

/**
 * @param {string} moduleName 子模块名，如 wxpay_refund
 * @param {Object} payload 传给子模块的参数
 * @returns {Promise<Object>} 子模块返回体
 */
async function callModule(moduleName, payload) {
  let res;
  try {
    res = await cloud.callFunction({
      name: 'cloudbase_module',
      data: { name: moduleName, data: payload },
    });
  } catch (err) {
    const message = String((err && err.message) || err);
    const error = new Error(
      /FUNCTION_NOT_FOUND|not found|does not exist/i.test(message)
        ? '微信支付未配置：云开发控制台中不存在 cloudbase_module 云函数'
        : `调用 ${moduleName} 失败：${message}`
    );
    error.code = 'PAY_NOT_CONFIGURED';
    throw error;
  }

  const result = (res && res.result) || {};
  if (typeof result.code === 'number' && result.code !== 0) {
    const error = new Error(result.msg || `${moduleName} 调用失败（code=${result.code}）`);
    error.code = 'PAY_MODULE_REJECTED';
    throw error;
  }
  return result;
}

module.exports = { callModule };
