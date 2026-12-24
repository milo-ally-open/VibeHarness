
不要忘了；一定要(尽量多地读取， 不要产生片面的理解。)读取源码，复刻，(目录规范! 代码规范!) ; 1 : 1 !!! !!! !!!
不要忘了；一定要(尽量多地读取，不要产生片面的理解。)读取源码，复刻，(目录规范! 代码规范!) ; 1 : 1 !!! !!! !!!
不要忘了；一定要按需(尽量多地读取，不要产生片面的理解。)读取源码，复刻，(目录规范! 代码规范!) ; 1 : 1 !!! !!! !!!
全面 "对标" MewoCode。（甚至是复刻!!!）(desktop(ui)层, server层, kernel(agent runtime)层, 必要时可以调整 内核 (packages组
全面 "对标" MewoCode。（甚至是复刻!!!）(desktop(ui)层, server层, kernel(agent runtime)层, 必要时可以调整 内核 (packages组
全面 "对标" MewoCode。（甚至是复刻!!!）(desktop(ui)层, server层, kernel(agent runtime)层, 必要时可以调整 内核 (packages组
全面 "对标" MewoCode。（甚至是复刻!!!）(desktop(ui)层, server层, kernel(agent runtime)层, 必要时可以调整 内核 (packages组
全面 "对标" MewoCode。（甚至是复刻!!!）(desktop(ui)层, server层, kernel(agent runtime)层, 必要时可以调整 内核 (packages组

- 全面 "对标" MewoCode。（甚至是复刻!!!）(desktop(ui)层, server层, kernel(agent runtime)层, 必要时可以调整 内核 (packages组）
- GUI：像素级复刻（允许照抄组件、编排、排版等）。
- Agent 内核：用我们自己的内核；Agent 运行时和编排、功能要和它们的 agent 完全一致。
- 确认技术栈：如果我没看错的话，这是一个 Electron 应用（已确认）。
- 品牌：注意不要用它的名字，而是我们的名字。
- agent 内核（src/packages, src/kernel）基本组件package 和 运行时内核
- server（src/server）：相当于 BFF（backend for frontend）service，也是对齐我们的agent内核(kernel)的。
- gui (src/client/desktop, mobile（mobile先不做实现）)：像素级、组件级对齐 MewoCode（注意用我们的名字）。
packages/ (按照现有目录结构找规律) kernel/
(按照现有目录结构找规律)  server/
（按照标准的 TypeScript Backend for frontend service 的开发范式来建立 BFF 服务，目录结构也要整齐划一）
- 从 src/client/desktop/ 出发，完成真正的用户体验 (组件，动画，用法，视觉效果等) 对齐 原项目
- 上面的对接好 src/server/
- 必要的时候改 src/kernel/
- 初始约束：还有——不要修改 kernel 包。
- 必要时的修订：必要的时候可以改造或者扩充我们的内核。
- 修订的具体条件：如果你要增加或改动 kernel 也可以，不过确保增加或者改动都是可以复用的模块——我们的 kernel 是为了确保我们的 agent 的编程规范性创造的。
- 再次确认：如果你真的需要修改 kernel 内核 packages 组合，随时修改就行了。
给 agent 的执行口径：默认不动 kernel；只有当"复用模块 + 规范一致性"两个条件都满足时，才按修订条款动手，并在 .codex 记录动机。
- 注意 子 Agent 工作流编排也在我们的实现范围之内。(子agent的模型要继承父agent的模型)
- 要求 1:1 复刻 MewoCode 中的工作流可编辑界面。
- 确保我们现在的每一个工具可以被 Spec 工具读取，Enhance 工具可控地改进。
- 当前的 kernel 下的目录结构的组织和代码管理非常好。
- 这个项目的其他层级（server、client）也要模仿这种细粒度和方式，整齐划一地进行组织。
- 并且要尽量保证集成测试的覆盖率。
- 注意以后编译产物禁止出现在 src 及其子目录。
- 注意持续集成意识：适当 add 和 commit 和 push。
