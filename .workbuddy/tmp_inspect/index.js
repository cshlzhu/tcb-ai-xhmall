const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

exports.main = async () => {
  const [products, categories] = await Promise.all([
    db.collection('products').limit(100).get().catch((e) => ({ data: [], err: String(e) })),
    db.collection('categories').limit(100).get().catch((e) => ({ data: [], err: String(e) })),
  ]);
  return {
    productCount: products.data.length,
    products: products.data.map((p) => ({
      _id: p._id,
      name: p.name,
      categories: p.categories,
      category: p.category,
      type: p.type,
      price: p.price,
      sales: p.sales,
    })),
    categories: categories.data,
    productErr: products.err,
    categoryErr: categories.err,
  };
};
