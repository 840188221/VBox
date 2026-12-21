<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// "Mine" page placeholder for the M1 app shell; login/profile arrive later.
import { ElButton } from 'element-plus'
import AppIcon from '../components/AppIcon.vue'

function goHome(): void {
  if (typeof location !== 'undefined') location.hash = '#/home'
}

function goHistory(): void {
  if (typeof location !== 'undefined') location.hash = '#/history'
}

function goParse(): void {
  if (typeof location !== 'undefined') location.hash = '#/parse'
}
</script>

<template>
  <section class="placeholder-page stack" aria-labelledby="mine-heading">
    <div class="card placeholder-card">
      <span class="placeholder-mark" aria-hidden="true">
        <AppIcon name="user" :size="26" />
      </span>
      <p class="eyebrow">个人中心</p>
      <h1 id="mine-heading" class="page-title">我的</h1>
      <p class="body-text">
        登录与个人中心正在接入中。登录将由 VBox 宿主安全窗口完成，本插件不会读取或保存你的 Cookie 与令牌。
      </p>
      <ul class="placeholder-list">
        <li><AppIcon name="check" :size="15" /><span>扫码登录与登录态检测</span></li>
        <li><AppIcon name="check" :size="15" /><span>我的收藏、点赞与观看历史</span></li>
        <li><AppIcon name="check" :size="15" /><span>退出登录与本地下载记录</span></li>
      </ul>
      <div class="placeholder-actions">
        <ElButton type="primary" @click="goParse">
          <AppIcon name="wand" :size="16" />
          <span>解析视频</span>
        </ElButton>
        <ElButton @click="goHistory">
          <AppIcon name="history" :size="16" />
          <span>本地历史</span>
        </ElButton>
        <ElButton @click="goHome">
          <AppIcon name="home" :size="16" />
          <span>返回推荐</span>
        </ElButton>
      </div>
    </div>
  </section>
</template>
