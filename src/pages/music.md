---
layout: ../layouts/PageLayout.astro
title: "歌单"
description: "我喜欢的音乐"
---

{% media audio %}
- title: 网易云歌单
  list:
    - https://music.163.com/#/my/m/music/playlist?id=2645630674
{% endmedia %}

<iframe
  title="Spotify playlist"
  class="w-full rounded-xl"
  style="border:0"
  src="https://open.spotify.com/embed/playlist/4kHeyIpOqMfTJTbLuMXODz?utm_source=generator"
  width="100%"
  height="380"
  frameborder="0"
  allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
  loading="lazy"
></iframe>