import { getAddressById, addAddress, updateAddress, deleteAddress } from '../../../services/address';

// 兜底数据：当数据库无法访问时使用
const FALLBACK_CAMPUSES = ['北苑校区', '南苑校区', '银屏岭校区'];
const FALLBACK_BUILDINGS = Array.from({ length: 23 }, (_, i) => `${i + 1}栋宿舍楼`);

Page({
  data: {
    isEdit: false,
    addressId: '',
    form: {
      name: '',
      phone: '',
      campus: '',
      building: '',
      room: '',
      isDefault: false,
    },
    // 二段滚轮选择器
    schoolColumns: [[], []],
    schoolValue: [0, 0],
    schoolDisplay: '请选择宿舍楼地址',
    campusList: [],
    buildingList: [],
    submitting: false,
  },

  onLoad(options) {
    this.loadSchoolData();
    if (options.id) {
      this.setData({ isEdit: true, addressId: options.id });
      this.loadAddressDetail(options.id);
      wx.setNavigationBarTitle({ title: '编辑地址' });
    } else {
      wx.setNavigationBarTitle({ title: '添加地址' });
    }
  },

  async loadSchoolData() {
    try {
      const db = wx.cloud.database();
      const [campusRes, buildingRes] = await Promise.all([
        db.collection('school').where({ type: 'campus' }).orderBy('order', 'asc').limit(100).get(),
        db.collection('school').where({ type: 'building' }).orderBy('order', 'asc').limit(100).get(),
      ]);
      let campusNames = campusRes.data.map((c) => c.name);
      let buildingNames = buildingRes.data.map((b) => b.name);

      // 数据库查询结果为空或异常时，使用兜底数据
      if (campusNames.length === 0 || buildingNames.length === 0) {
        console.warn('school 集合数据为空，使用本地兜底数据');
        campusNames = FALLBACK_CAMPUSES;
        buildingNames = FALLBACK_BUILDINGS;
      }

      const campusList = campusNames.map((name, idx) => ({ name, order: idx + 1 }));
      const buildingList = buildingNames.map((name, idx) => ({ name, order: idx + 1 }));

      this.setData({
        campusList,
        buildingList,
        schoolColumns: [campusNames, buildingNames],
      });
    } catch (error) {
      console.error('加载学校数据失败，使用兜底数据：', error);
      // 数据库访问失败时使用兜底数据
      const campusList = FALLBACK_CAMPUSES.map((name, idx) => ({ name, order: idx + 1 }));
      const buildingList = FALLBACK_BUILDINGS.map((name, idx) => ({ name, order: idx + 1 }));
      this.setData({
        campusList,
        buildingList,
        schoolColumns: [FALLBACK_CAMPUSES, FALLBACK_BUILDINGS],
      });
    }
  },

  async loadAddressDetail(id) {
    try {
      const data = await getAddressById(id);
      if (data) {
        const campusIndex = this.data.campusList.findIndex((c) => c.name === data.campus);
        const buildingIndex = this.data.buildingList.findIndex((b) => b.name === data.building);
        this.setData({
          form: {
            name: data.name || '',
            phone: data.phone || '',
            campus: data.campus || '',
            building: data.building || '',
            room: data.room || '',
            isDefault: data.isDefault || false,
          },
          schoolValue: [
            campusIndex >= 0 ? campusIndex : 0,
            buildingIndex >= 0 ? buildingIndex : 0,
          ],
          schoolDisplay: data.campus && data.building
            ? `${data.campus} ${data.building}`
            : '请选择宿舍楼地址',
        });
      }
    } catch (error) {
      console.error('加载地址详情失败：', error);
      wx.showToast({ title: '加载失败', icon: 'none' });
    }
  },

  // 表单输入
  onNameInput(e) {
    this.setData({ 'form.name': e.detail });
  },

  onPhoneInput(e) {
    this.setData({ 'form.phone': e.detail });
  },

  onRoomInput(e) {
    // 只允许输入数字
    this.setData({ 'form.room': e.detail.replace(/\D/g, '') });
  },

  // 宿舍楼地址二段选择
  onSchoolChange(e) {
    const [campusIdx, buildingIdx] = e.detail.value;
    const campus = this.data.campusList[campusIdx].name;
    const building = this.data.buildingList[buildingIdx].name;
    this.setData({
      'form.campus': campus,
      'form.building': building,
      schoolValue: e.detail.value,
      schoolDisplay: `${campus} ${building}`,
    });
  },

  // 默认地址开关
  onDefaultChange(e) {
    this.setData({ 'form.isDefault': e.detail });
  },

  // 表单验证
  validateForm() {
    const { name, phone, campus, building, room } = this.data.form;

    if (!name.trim()) {
      wx.showToast({ title: '请输入收货人姓名', icon: 'none' });
      return false;
    }

    if (!phone.trim()) {
      wx.showToast({ title: '请输入联系电话', icon: 'none' });
      return false;
    }

    const phoneReg = /^1[3-9]\d{9}$/;
    if (!phoneReg.test(phone.trim())) {
      wx.showToast({ title: '请输入正确的手机号', icon: 'none' });
      return false;
    }

    if (!campus || !building) {
      wx.showToast({ title: '请选择宿舍楼地址', icon: 'none' });
      return false;
    }

    if (!room.trim()) {
      wx.showToast({ title: '请输入房号', icon: 'none' });
      return false;
    }

    return true;
  },

  // 保存地址
  async onSave() {
    if (!this.validateForm()) return;
    if (this.data.submitting) return;

    this.setData({ submitting: true });

    try {
      const { name, phone, campus, building, room, isDefault } = this.data.form;
      const formData = {
        name: name.trim(),
        phone: phone.trim(),
        campus,
        building,
        room: room.trim(),
        isDefault,
      };

      if (this.data.isEdit) {
        await updateAddress(this.data.addressId, formData);
        wx.showToast({ title: '修改成功', icon: 'success' });
      } else {
        await addAddress(formData);
        wx.showToast({ title: '添加成功', icon: 'success' });
      }

      setTimeout(() => {
        wx.navigateBack();
      }, 1200);
    } catch (error) {
      console.error('保存地址失败：', error);
      wx.showToast({ title: '保存失败', icon: 'none' });
    } finally {
      this.setData({ submitting: false });
    }
  },

  onShareAppMessage() {
    return {
      title: '我的小程序',
      path: '/pages/index/index',
    };
  },

  // 删除地址
  onDelete() {
    wx.showModal({
      title: '确认删除',
      content: '确定要删除该地址吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            await deleteAddress(this.data.addressId);
            wx.showToast({ title: '已删除', icon: 'success' });
            setTimeout(() => {
              wx.navigateBack();
            }, 1000);
          } catch (error) {
            wx.showToast({ title: '删除失败', icon: 'none' });
          }
        }
      },
    });
  },
});
