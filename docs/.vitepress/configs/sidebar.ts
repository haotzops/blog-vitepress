import type { DefaultTheme } from "vitepress";

export const sidebar: DefaultTheme.Config["sidebar"] = {
  // AI 经验与工程实践
  "/ai-experience/": [
    {
      text: "AI 经验与工程实践",
      items: [
        { text: "全局导览", link: "/ai-experience/" },
        { text: "AGENTS.md 从全局到项目目录", link: "/ai-experience/agents-md" },
        { text: "Tool 大于 Skill", link: "/ai-experience/tool-over-skill" },
        { text: "如何缩小技术信息差", link: "/ai-experience/reduce-tech-gap" },
      ],
    },
  ],
  // fullops：面向运维面试的全栈能力展示与深度实践
  "/fullops/": [
    {
      text: "导览与设计哲学",
      items: [
        { text: "快速导览", link: "/fullops/" },
        { text: "FullOps 介绍", link: "/fullops/introduction" },
        { text: "精华亮点总览", link: "/fullops/awesome/" },
        { text: "AI 驱动 90% 运维开发", link: "/fullops/awesome/how-ai-driven-dev" },
        { text: "设计细节总览", link: "/fullops/design/" },
        { text: "可恢复性与 FinOps 哲学", link: "/fullops/design/recoverable" },
      ],
    },
    {
      text: "基础设施与自动化",
      items: [
        { text: "Terraform 3AZ 与双 NLB 架构", link: "/fullops/architecture/cloud-iac" },
        { text: "动态生成 Ansible Inventory", link: "/fullops/architecture/dynamic-inventory" },
        { text: "GitLab 与 Runner 零交互自举", link: "/fullops/devops/gitlab-automation" },
        { text: "Argo CD 声明式 GitOps 交付", link: "/fullops/devops/gitops-argocd" },
      ],
    },
    {
      text: "云原生内核与网络",
      items: [
        { text: "Kubeadm HA 与 etcd 保护", link: "/fullops/kubernetes/kubeadm-ha-etcd" },
        { text: "Cilium eBPF 替代 kube-proxy", link: "/fullops/kubernetes/cilium-ebpf" },
        { text: "Kubernetes Gateway API 落地", link: "/fullops/kubernetes/gateway-api" },
        { text: "阿里云 CSI 与拓扑感知调度", link: "/fullops/kubernetes/storage-csi" },
      ],
    },
    {
      text: "可观测性与 SRE 实践",
      items: [
        { text: "全栈监控与日志管道", link: "/fullops/observability/monitoring-stack" },
        { text: "告警治理与 Webhook 凭据安全", link: "/fullops/observability/alertmanager-security" },
      ],
    },
    {
      text: "安全生产与实战排坑",
      items: [
        { text: "零公网暴露与 Bastion 纵深防御", link: "/fullops/security/bastion-zero-trust" },
        { text: "Gitleaks 与 RAM 凭据合规", link: "/fullops/security/secrets-management" },
        { text: "生产级硬核排坑录", link: "/fullops/troubleshooting/" },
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
