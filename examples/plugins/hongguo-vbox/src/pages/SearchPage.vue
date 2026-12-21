<script setup lang="ts">
// SPDX-License-Identifier: GPL-3.0-only
// Search page placeholder for the M1 app shell; search arrives in M2.
import { ElButton } from 'element-plus'
import AppIcon from '../components/AppIcon.vue'

function goHome(): void {
  if (typeof location !== 'undefined') location.hash = '#/home'
}

function goParse(): void {
  if (typeof location !== 'undefined') location.hash = '#/parse'
}
</script>

<template>
  <section class="placeholder-page stack" aria-labelledby="search-heading">
    <div class="card placeholder-card">
      <span class="placeholder-mark" aria-hidden="true">
        <AppIcon name="search" :size="26" />
      </span>
      <p class="eyebrow">发现好剧</p>
      <h1 id="search-heading" class="page-title">搜索短剧</h1>
      <p class="body-text">
        搜索能力正在接入官方接口，之后可以按剧名查找短剧、查看搜索建议，并直接进入剧集详情或解析播放。
      </p>
      <ul class="placeholder-list">
        <li><AppIcon name="check" :size="15" /><span>按剧名搜索短剧与漫剧</span></li>
        <li><AppIcon name="check" :size="15" /><span>分页加载与关键词建议</span></li>
        <li><AppIcon name="check" :size="15" /><span>一键跳转详情或解析首集</span></li>
      </ul>
      <div class="placeholder-actions">
        <ElButton type="primary" @click="goHome">
          <AppIcon name="home" :size="16" />
          <span>去推荐看看</span>
        </ElButton>
        <ElButton @click="goParse">
          <AppIcon name="wand" :size="16" />
          <span>按视频 ID 解析</span>
        </ElButton>
      </div>
    </div>
  </section>
</template>
