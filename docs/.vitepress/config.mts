import {
  groupIconMdPlugin,
  groupIconVitePlugin,
} from "vitepress-plugin-group-icons";
import llmstxt, {
  copyOrDownloadAsMarkdownButtons,
} from "vitepress-plugin-llms";
import { nav, sidebar } from "./configs/index.ts";
import { tokenizeZh } from "./configs/tokenize.ts";

// https://vitepress.dev/reference/site-config
export default {
  // 标题（浏览器后缀）
  title: "Haotian Zheng",
  // 描述
  description: "我的技术博客",
  // 语言
  lang: "zh-CN",
  // 根目录，如果需要部署成https://github.com/blog/的形式，则设置/blog/
  base: "/",
  // 文档最后更新时间展示
  lastUpdated: true,
  // 去除浏览器链接中的.html后缀
  cleanUrls: true,
  // markdown显示行数
  markdown: {
    lineNumbers: true,
    // 单个换行符渲染为 <br>（GitHub 风格），关闭标准 Markdown 的软换行合并
    breaks: true,
    image: {
      // 开启图片懒加载
      lazyLoading: true,
    },
    config(md) {
      md.use(groupIconMdPlugin); //代码组图标
      md.use(copyOrDownloadAsMarkdownButtons); //每页 复制/下载 为 Markdown 按钮
    },
  },
  vite: {
    plugins: [
      groupIconVitePlugin(), //代码组图标
      llmstxt(), //生成 llms.txt / llms-full.txt
    ],
  },
  srcDir: "src",
  sitemap: {
    hostname: "https://haotzops.com",
  },
  //appearance: true,
  // head设置
  head: [
    // 浏览器中图标
    ["link", { rel: "icon", href: "/logo.ico" }],
    // 添加百度统计代码
    // ['script', {},
    // `
    //   var _hmt = _hmt || [];
    //   (function() {
    //     var hm = document.createElement("script");
    //     hm.src = "https://hm.baidu.com/hm.js?自己申请";
    //     var s = document.getElementsByTagName("script")[0];
    //     s.parentNode.insertBefore(hm, s);
    //   })();
    // `
    // ]
  ],
  // 主题设置
  themeConfig: {
    // https://vitepress.dev/reference/default-theme-config
    // 左上角logo
    logo: "/hero-logo.webp",
    externalLinkIcon: true,
    // 首页右上角导航栏
    nav,
    // 文章左侧导航栏
    sidebar,
    //侧边栏文字更改(移动端)
    sidebarMenuLabel: "目录",
    //返回顶部文字修改
    returnToTopLabel: "返回顶部",
    // 文章底部导航栏的自定义配置，默认是英语
    docFooter: {
      prev: "上一篇",
      next: "下一篇",
    },
    // 文章右侧目录展示级别和标题
    outline: {
      level: [2, 4],
      label: "文章目录",
    },
    // 文章更新时间的前缀文本
    lastUpdated: {
      text: "最后更新时间",
      formatOptions: {
        dateStyle: "full",
        timeStyle: "medium",
      },
    },
    // 搜索：VitePress 内置本地静态搜索（启用中文分词）
    search: {
      provider: "local",
      options: {
        detailedView: true,
        miniSearch: {
          options: {
            tokenize: tokenizeZh,
          },
          searchOptions: {
            combineWith: "AND",
            fuzzy: (term) => (term.length > 3 ? 0.2 : false),
            prefix: (term) => term.length > 1,
            boost: { title: 4, text: 2, titles: 1 },
          },
        },
        translations: {
          button: {
            buttonText: "搜索",
            buttonAriaLabel: "搜索",
          },
          modal: {
            displayDetails: "显示详细列表",
            resetButtonTitle: "清除查询条件",
            backButtonTitle: "关闭搜索",
            noResultsText: "无法找到相关结果",
            footer: {
              selectText: "选择",
              selectKeyAriaLabel: "回车键",
              navigateText: "切换",
              navigateUpKeyAriaLabel: "向上箭头",
              navigateDownKeyAriaLabel: "向下箭头",
              closeText: "关闭",
              closeKeyAriaLabel: "Esc 键",
            },
          },
        },
      },
    },
    // 右上角Github链接
    socialLinks: [{ icon: "github", link: "https://github.com/haotzops" }],
    footer: {
      copyright:
        'Copyright © 2026 <a href="https://github.com/haotzops">Haotian Zheng</a>',
    },
  },
};
