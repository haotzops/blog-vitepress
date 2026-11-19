import type { DefaultTheme } from "vitepress";

export const nav: DefaultTheme.Config["nav"] = [
  { text: "首页", link: "/" },
  { text: "我的简历", link: "https://cv.haotzops.com" },
  {
    text: "AI经验",
    items: [
      { text: "导览", link: "/ai-experience/" },
      { text: "AGENTS.md 从全局到项目目录", link: "/ai-experience/agents-md" },
      { text: "Tool 大于 Skill", link: "/ai-experience/tool-over-skill" },
      { text: "如何缩小技术信息差", link: "/ai-experience/reduce-tech-gap" },
    ],
  },
  {
    text: "fullops",
    items: [
      { text: "导览与哲学", link: "/fullops/" },
      { text: "基础设施与自动化", link: "/fullops/architecture/cloud-iac" },
      { text: "云原生与 eBPF 网络", link: "/fullops/kubernetes/kubeadm-ha-etcd" },
      { text: "可观测与安全排坑", link: "/fullops/observability/monitoring-stack" },
      { text: "项目亮点总览", link: "/fullops/awesome/" },
      { text: "设计细节总览", link: "/fullops/design/" },
    ],
  },
  {
    text: "自托管",
    items: [
      { text: "导览", link: "/self-hosted/" },
      { text: "NAS", link: "/self-hosted/nas" },
      { text: "VPS", link: "/self-hosted/vps" },
    ],
  },
  {
    text: "插件开发",
    items: [
      { text: "导览", link: "/plugin-dev/" },
      { text: "Pi 扩展生态", link: "/plugin-dev/pi-coding-agent" },
      { text: "在 Zed 刷 LeetCode", link: "/plugin-dev/zed-ide" },
      { text: "Obsidian 插件开发", link: "/plugin-dev/obsidian" },
    ],
  },
  { text: "关于我", link: "/about" },
];
