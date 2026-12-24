<!-- 云盘层级布局：/cloud 下的首页 / 搜索结果 / 云盘管理共用。
     父布局被默认布局的 KeepAlive 缓存，从搜索/管理返回首页时不重新加载。 -->
<script setup lang="ts">
import { computed } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import LayoutFade from '@/components/LayoutFade.vue'
import { EmptyRouteView } from './layoutGuard'

defineOptions({ name: 'CloudLayout' })

const route = useRoute()
/** 仅当前路由属于云盘分组时才渲染（隐藏/缓存状态下不跟随别家路由挂载子页面） */
const isOwnRoute = computed(() => route.matched[0]?.path === '/cloud')
</script>

<template>
  <LayoutFade :depth="1">
    <RouterView v-slot="{ Component }">
      <KeepAlive :include="['CloudHomeView', 'CloudSearchView', 'CloudManageView']">
        <component :is="isOwnRoute ? Component : EmptyRouteView" />
      </KeepAlive>
    </RouterView>
  </LayoutFade>
</template>