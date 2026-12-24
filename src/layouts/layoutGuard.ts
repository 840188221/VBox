// 嵌套布局的 RouterView 护栏：
// 父布局被 KeepAlive 缓存后，隐藏状态下它的内部 RouterView 仍会响应全局路由变化，
// 从而把「别家布局的页面」（例如历史/收藏/搜索共用 DetailView）挂载到自己的子树里，
// 造成同一详情页被多个缓存布局同时挂载、重复 loadDetail / 重复起播 / 重复播放器打开。
// 这里提供一个空占位组件：当前路由不属于本布局时渲染它，KeepAlive 不会缓存未包含的组件。
import { defineComponent, h } from 'vue'

export const EmptyRouteView = defineComponent({
  name: 'EmptyRouteView',
  setup() {
    return () => h('span', { class: 'layout-empty-view', style: 'display:none' })
  },
})
