<!-- /plugin/:key/:page? 只负责路由匹配与侧栏高亮；
     真正的插件页面由默认布局中常驻的 PluginHost 渲染，避免路由切换时卸载 iframe。 -->
<template>
  <div class="plugin-route-placeholder" aria-hidden="true" />
</template>

<style scoped>
.plugin-route-placeholder {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
</style>
