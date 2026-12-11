import type { DefaultTheme } from "vitepress";

export const sidebar: DefaultTheme.Config["sidebar"] = {
  // AI 实践
  "/ai/": [
    {
      text: "AI实践",
      items: [
        { text: "导览", link: "/ai/" },
        { text: "AGENTS.md 怎么写的", link: "/ai/agents-md" },
        { text: "Agent 权限限制 —— Cli封装", link: "/ai/agent-policy" },
      ],
    },
  ],
  // fullops：面向运维面试的全栈能力展示与深度实践
  "/fullops/": [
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
  ],
  // 自托管
  "/self-hosted/": [
    {
      text: "开始",
      items: [{ text: "全局导览", link: "/self-hosted/" }],
    },
    {
      text: "NAS",
      items: [{ text: "NAS 导览", link: "/self-hosted/nas" }],
    },
    {
      text: "VPS",
      items: [{ text: "VPS 导览", link: "/self-hosted/vps" }],
    },
    {
      text: "软路由",
      items: [{ text: "软路由导览", link: "/self-hosted/switch" }],
    },
  ],
  // 插件开发
  "/plugin-dev/": [
    {
      text: "开始",
      items: [{ text: "全局导览", link: "/plugin-dev/" }],
    },
    {
      text: "Pi Coding Agent",
      items: [
        { text: "Packages 导览", link: "/plugin-dev/pi-coding-agent" },
        { text: "pi-statusline · 终端仪表盘", link: "/plugin-dev/pi/statusline" },
        { text: "pi-duel · Ghostty A/B 竞技场", link: "/plugin-dev/pi/duel" },
        { text: "pi-render · 极简工具渲染", link: "/plugin-dev/pi/render" },
        { text: "pi-luna · Codex 备用模型", link: "/plugin-dev/pi/luna" },
      ],
    },
    {
      text: "Zed IDE",
      items: [{ text: "在 Zed 刷 LeetCode", link: "/plugin-dev/zed-ide" }],
    },
    {
      text: "Obsidian",
      items: [{ text: "Obsidian 导览", link: "/plugin-dev/obsidian" }],
    },
  ],
};
