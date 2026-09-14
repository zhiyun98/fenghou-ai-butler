const api = require('../../api')
Page({
  data: { baseUrl:'', token:'', userId:'', serverUrl:'', accessToken:'', deviceId:'', agentId:'', text:'', messages:[], busy:false, error:'', steps:[], elapsed:0, showProcess:false, sessionTitle:'新会话' },
  async onLoad() { const title=wx.getStorageSync('fenghou_session_title')||'新会话'; this.setData({ sessionTitle:title, baseUrl:wx.getStorageSync('fenghou_base_url')||'', token:wx.getStorageSync('fenghou_token')||'', userId:wx.getStorageSync('fenghou_user_id')||'', serverUrl:wx.getStorageSync('fenghou_server_url')||'', accessToken:wx.getStorageSync('fenghou_access_token')||'', deviceId:wx.getStorageSync('fenghou_device_id')||'', agentId:wx.getStorageSync('fenghou_agent_id')||'', messages:wx.getStorageSync('fenghou_messages')||[] }); if(this.data.serverUrl&&this.data.accessToken){try{const d=await api.listDevices(this.data.serverUrl,this.data.accessToken);const device=(d.data||[]).find(x=>x.status!=='REVOKED');if(device&&!this.data.deviceId){wx.setStorageSync('fenghou_device_id',device.id);this.setData({deviceId:device.id})}const a=await api.listAgents(this.data.serverUrl,this.data.accessToken);const agent=(a.data||[]).find(x=>x.status==='PUBLISHED');if(agent&&!this.data.agentId){wx.setStorageSync('fenghou_agent_id',agent.id);this.setData({agentId:agent.id})}}catch(e){}} },
  input(e) { this.setData({ text:e.detail.value }) },
  async send() {
    const text=this.data.text.trim(); if(!text||this.data.busy)return
    const messages=this.data.messages.concat([{role:'user',content:text,time:'刚刚'}]); const started=Date.now(); this.setData({messages,text:'',busy:true,error:'',steps:['已发送','思考与处理'],elapsed:0,showProcess:false}); this._timer=setInterval(()=>this.setData({elapsed:Date.now()-started}),1000)
    try {
      let answer, failed=false
      if(this.data.serverUrl&&this.data.accessToken&&this.data.deviceId&&this.data.agentId){
        const created=await api.createTask(this.data.serverUrl,this.data.accessToken,{agentId:this.data.agentId,deviceId:this.data.deviceId,input:{text}},`miniapp-${Date.now()}-${Math.random().toString(36).slice(2)}`)
        if(created.code!=='OK')throw new Error(created.message||'任务创建失败')
        this.setData({steps:['已发送','排队中']})
        const task=await api.waitTask(this.data.serverUrl,this.data.accessToken,created.data.id,(item,events)=>this.setData({steps:events&&events.length?['已发送',...events.map(e=>e.summary).slice(-4)]:['已发送',item.status==='QUEUED'?'排队中':'执行中']}))
        if(task.status==='SUCCEEDED')answer=task.result&& (task.result.text||task.result.reply)||'已完成'; else {answer=task.status==='CANCELLED'?'用户已取消':(task.errorCode||'执行失败');failed=task.status==='FAILED'}
      } else { const r=await api.request(this.data.baseUrl,this.data.token,text,this.data.userId); answer=r.ok?(r.reply||'已完成'):(r.reason||'执行失败'); failed=!r.ok }
      const next=messages.concat([{role:'assistant',content:answer,time:'刚刚',error:failed}]); this.setData({messages:next,steps:failed?['已发送','处理失败']:['已发送','已完成']}); wx.setStorageSync('fenghou_messages',next)
    }
    catch(e){this.setData({error:'连接失败，请检查桌面端是否在线',steps:['已发送','处理失败']})} finally {clearInterval(this._timer); this.setData({busy:false})}
  },
  stop(){clearInterval(this._timer); this.setData({busy:false,steps:['已发送','用户已取消'],messages:this.data.messages.concat([{role:'assistant',content:'用户已取消',time:'刚刚'}])}); wx.setStorageSync('fenghou_messages',this.data.messages)},
  toggleProcess(){this.setData({showProcess:!this.data.showProcess})},
  copy(e){wx.setClipboardData({data:e.currentTarget.dataset.content||''})},
  showSessionMenu(){wx.showActionSheet({itemList:['重命名会话','清空当前会话'],success:res=>{if(res.tapIndex===0)this.renameSession();else if(res.tapIndex===1)this.clearSession()}})},
  renameSession(){wx.showModal({title:'重命名会话',editable:true,placeholderText:'输入会话名称',content:this.data.sessionTitle,success:res=>{if(res.confirm&&res.content.trim()){const title=res.content.trim();wx.setStorageSync('fenghou_session_title',title);this.setData({sessionTitle:title})}}})},
  clearSession(){wx.showModal({title:'清空会话',content:'将删除当前聊天记录，是否继续？',success:res=>{if(res.confirm){wx.removeStorageSync('fenghou_messages');this.setData({messages:[],error:'',steps:[]})}}})},
  onUnload(){clearInterval(this._timer)},
  onAction(){this.data.busy?this.stop():this.send()},
})
