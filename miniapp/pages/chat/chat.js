const api = require('../../api')
Page({
  data: { baseUrl:'', token:'', userId:'', text:'', messages:[], busy:false, error:'' },
  onLoad() { this.setData({ baseUrl:wx.getStorageSync('fenghou_base_url')||'', token:wx.getStorageSync('fenghou_token')||'', userId:wx.getStorageSync('fenghou_user_id')||'', messages:wx.getStorageSync('fenghou_messages')||[] }) },
  input(e) { this.setData({ text:e.detail.value }) },
  async send() {
    const text=this.data.text.trim(); if(!text||this.data.busy)return
    const messages=this.data.messages.concat([{role:'user',content:text,time:'刚刚'}]); this.setData({messages,text:'',busy:true,error:''})
    try { const r=await api.request(this.data.baseUrl,this.data.token,text,this.data.userId); const next=messages.concat([{role:'assistant',content:r.ok?(r.reply||'已完成'):(r.reason||'执行失败'),time:'刚刚',error:!r.ok}]); this.setData({messages:next}); wx.setStorageSync('fenghou_messages',next) }
    catch(e){this.setData({error:'连接失败，请检查桌面端是否在线'})} finally {this.setData({busy:false})}
  },
  stop(){this.setData({busy:false,messages:this.data.messages.concat([{role:'assistant',content:'用户已取消',time:'刚刚'}])})},
  onAction(){this.data.busy?this.stop():this.send()},
})
