import type { DefaultTheme } from "vitepress";

export const nav: DefaultTheme.Config["nav"] = [
  { text: "首页", link: "/" },
  { text: "我的简历", link: "https://cv.haotzops.com" },
  {
    text: "AI实践",
    items: [
      { text: "导览", link: "/ai/" },
      { text: "AGENTS.md 怎么写的", link: "/ai/agents-md" },
      { text: "Agent 权限限制 —— Cli封装", link: "/ai/agent-policy" },
    ],
  },
  {
    text: "fullops",
    items: [
      { text: "导览", link: "/fullops/" },
      { text: "项目取舍", link: "/fullops/architecture/project" },
      { text: "基础设施与自动化", link: "/fullops/architecture/cloud-iac" },
      { text: "东西南北向网络", link: "/fullops/kubernetes/kubeadm-ha-etcd" },
      { text: "可观测栈", link: "/fullops/observability/monitoring-stack" },
      { text: "CI/CD", link: "/fullops/ci-cd/ci-cd" },
    ],
  },
  {
    text: "自托管",
    items: [
      { text: "导览", link: "/self-hosted/" },
      { text: "NAS", link: "/self-hosted/nas" },
      { text: "VPS", link: "/self-hosted/vps" },
      { text: "软路由", link: "/self-hosted/switch" },
    ],
  },
  {
    text: "工具开发",
    items: [
      { text: "导览", link: "/plugin-dev/" },
      { text: "Pi 扩展生态", link: "/plugin-dev/pi-coding-agent" },
      { text: "在 Zed 刷 LeetCode", link: "/plugin-dev/zed-ide" },
      { text: "Obsidian 插件开发", link: "/plugin-dev/obsidian" },
    ],
  },
  { text: "关于我", link: "/about" },
];
