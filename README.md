# 环境监测记录

登记流域监测点位与水质分析数据，管理样品流转与超标报警，生成监测月报。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 监测站点 | `station` | 监测站点 | 站点编号、所属流域、监测类型 |
| 水质记录 | `water` | 水质记录 | 采样点位、溶解氧值、浊度读数 |
| 噪声监测 | `noise` | 噪声监测 | 监测点位、分贝读数、监测时段 |
| 气体分析 | `air` | 气体分析 | 监测点位、二氧化硫、氮氧化物 |
| 土壤检测 | `soil` | 土壤检测 | 采样编号、有机质、重金属 |
| 巡查路径 | `patrol` | 巡查路径 | 起点编号、终点编号、路径长度 |
| 监测设备 | `device` | 监测设备 | 设备编号、校准日期、下次维护 |
| 分析报告 | `lab` | 分析报告 | 样本编号、检测指标、分析方法 |
| 现场照片 | `photo` | 现场照片 | 拍摄对象、拍摄时段、照片序号 |
| 流量测定 | `flow` | 流量测定 | 断面编号、流速读数、过流面积 |
| 浮游生物 | `plankton` | 浮游生物 | 采样编号、优势种群、密度计数 |
| 底泥记录 | `sediment` | 底泥记录 | 断面编号、泥层厚度、有机质值 |
| 超标报警 | `alert` | 超标报警 | 监测项目、超标倍数、通知对象 |
| 样品流转 | `transfer` | 样品流转 | 样品编号、接收单位、送样日期 |
| 标样核查 | `calibration` | 标样核查 | 标样编号、标样浓度、核查结果 |
| 监测月报 | `monthly` | 监测月报 | 统计月份、流域名称、达标率 |
| 班次交班 | `handover` | 班次交班 | 交班人员、接班人员、待办事项 |
| 数据审核 | `audit` | 数据审核 | 审核编号、审核结论、审核日期 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `enviro-monitor-desk:entries` 这一项，或调用 `resetModule(模块)`。

## 班次交班的设备归属与代办办理

- 设备归属按负责人姓名**精确令牌匹配**（`src/domain/ownership.ts`）：
  「林静」不会命中「林静茹」，多人归属（顿号/逗号/斜杠分隔）与括号备注同样支持。
  `getDevicesForHandover(交班人员)` 因此只返回本次交班真实归属的待巡检设备。
- 在「班次交班」页执行既有「确认交班」后，`src/domain/handover-ops.ts` 会把本次归属设备
  幂等分派为设备待办（存储键 `deviceTodo`），并在设备台账行写入 `分派交班编号`/附注标记；
  「监测设备」页的「设备待办（交班分派）」面板（`data-testid="device-todo-panel"`）
  与交班页「展开关联数据」面板（`data-testid="cross-panel"`）都能核对同一批真实设备与姓名。
- 临时代办委托可播种在 `handoverDelegation`/`delegation` 等键，或直接写在交班行的
  `代办人/委托编号/核验码` 等字段上；交班页有委托面板（`data-testid="delegation-panel"`）
  支持核验码核验、切换当前办理人（`data-testid="operator-select"` / `operator-input` /
  `actor-chip-<姓名>`）。
- 办理原交班编号（任意既有 `登记编号`，兼容 `HAND-xxxx`）走
  `completeHandoverMaintenance({ selector, actor, verifyCode })`：
  未移交时原接班人（及交班原值班人）与已核验合法代办人均可办理；执行
  `transferResponsibility(...)` 明确移交后，原人员再办理会得到 `READ_ONLY_AFTER_TRANSFER`
  拒绝（只读查回），只有合法代办人可完成。
- 同一交班编号的办理有已完成凭证 + 办理锁双重 CAS，并发/重复提交只有一次真正办理成功，
  其余返回 `ALREADY_COMPLETED`。
- 浏览器控制台暴露了自动化验收钩子 `window.__HANDOVER_DESK__`
  （`src/api/automation.ts`），提供 `summary/scopeDevices/dispatch/verifyDelegation/
  transfer/complete/deviceTodos/completions/operatorOptions` 等只读与办理方法。
- 布局约定：关联数据面板位于查询表单之后展开，1280×720 下展开关联数据前后
  `[data-testid="query"]` 的垂直位移为 0（验收阈值 28px）。

