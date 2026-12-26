# 高效清单

> 把待办放进四个象限，让重要的事先被看见。

[**在线演示**](https://scriptgeeker.github.io/now-todo/) · [GitHub 仓库](https://github.com/scriptgeeker/now-todo)

高效清单（项目原名 Todo-List）是一个纯前端的四象限待办工具：用 **马上做、计划做、委派做、有空做** 整理任务。零依赖、零构建、无后端，数据只保存在当前浏览器，也可安装为 PWA 离线使用。

![now-todo 预览](./screenshot.png)

> 截图为示例数据，首次打开时是空清单。

## 功能

- **四象限看板**：马上做、计划做、委派做、有空做，桌面端与手机端自适应。
- **轻松整理**：标题、象限、备注随时编辑；拖拽排序、跨象限移动。
- **任务归档**：点击圆圈完成，已完成任务可搜索、恢复或查看详情；支持左滑删除、右滑还原与撤销。
- **备份与离线**：桌面端支持 JSON 备份的导出与导入；PWA 支持离线打开。
- **轻量私密**：无账号、无第三方请求、无统计追踪。

## 使用

直接访问在线演示：<https://scriptgeeker.github.io/now-todo/>

想在本地运行，可克隆仓库后启动任意静态文件服务：

```bash
git clone https://github.com/scriptgeeker/now-todo.git
cd now-todo
python -m http.server 4173
```

然后打开 <http://localhost:4173/>。也可以直接双击 [index.html](./index.html) 使用基本功能；

## 数据

任务只保存在当前浏览器的 `localStorage` 中，不会上传。清除站点数据会删除任务，换设备或清理浏览器前请先导出备份。

## 开发

无需安装依赖或构建，修改源码后刷新页面即可。目录结构：

```text
now-todo/
├─ index.html            # 页面结构
├─ style.css             # 样式与响应式布局
├─ script.js             # 交互逻辑、数据存储、导入导出与 PWA 注册
├─ manifest.webmanifest  # PWA 配置
├─ sw.js                 # Service Worker 离线缓存
├─ icons/                # 应用图标
└─ screenshot*.png       # 桌面端与手机端预览图
```

核心代码在 [index.html](./index.html)、[style.css](./style.css) 和 [script.js](./script.js) 中。若修改了需要离线缓存的资源，请同步更新 [sw.js](./sw.js) 中的缓存版本号。

欢迎提交 Issue 或 Pull Request。
