# EMSX 协议层零基础教程

> L3 | 权威：EMSX 协议层零基础教学——R/S 两平面、身份键、订阅副本模型、请求对账 | 不权威：API 字段逐项定义（见 `docs/api/`）、本仓库实现现状与差距（见 `docs/spec/project-structure.md` 与相关审计报告）

> 教学约定：每轮开头给「带着问题学」清单，结尾给「学完自测」清单（每轮只问一次）；上一轮答案在下一轮开头检查，答不出则详细解答后直接推进，不反复考。教学正文中用「【自测重点】」标出与自测直接相关的结论。本文按轮次追加，不覆盖旧轮。
>
> 图例：本文所有流程图均为等宽字符绘制，不依赖 Mermaid。

---

## 重启说明（2026-11-10）

从第 1 轮重新开始。以下「重启版第 1 轮」是当前教学序列；旧版第 1–3 轮保留在文末「历史版」中，仅作草稿，不再作为当前进度。

---

# 重启版第 1 轮：两条通道与五个对象

## 本轮清单

1. 为什么 EMSX 需要 `Request/Response` 和 `Subscription` 两条通道？只用一条会怎样？
2. `Session`、`Service`、`Request`、`Subscription`、`Event`、`Message`、`Element` 各是什么？
3. 一条请求的三种结果是什么？为什么响应不是状态？
4. 订阅的 `INIT_PAINT`、`EOI`、`New/Update/Delete`、`Heartbeat` 各是什么？
5. 五个编号分别是什么？哪个是业务键、哪个是日志号、哪个只是信封号？
6. 为什么说客户端在维护一个副本？缺号为什么不能继续用旧副本？

---

## 上一轮自测总结+解释

本轮是重启后的第一轮，没有上一轮自测。先用 3 个前置问题诊断：

```text
1. 券商回「收到」，订单就一定在工作吗？
2. 看板上出现一笔订单，一定是你刚才那条命令创建的吗？
3. 断线重连后，旧看板还能直接用来下单吗？
```

答不出没关系，正文会回答；本轮末尾自测再考一次。

---

## 知识点 1：为什么是两条通道

### 时序图 / 流程图 / 逻辑链

```text
只有 R 平面：
    你：下单
    券商：收到
    你：现在成交了吗？
    券商：……
    → 只能轮询，慢且容易漏状态。

只有 S 平面：
    你能看到所有订单和路由，
    但不能下单、改单、撤单。

R + S：
    命令走 R（Request/Response）
    状态走 S（Subscription）
    → 命令与状态分离，这是 EMSX 的设计意图。
```

```text
          ┌──────────────────────────┐
          │      blpapi Session      │
          ├────────────┬─────────────┤
          │  R 平面     │  S 平面      │
          │  命令通道   │  状态通道    │
          └─────┬──────┴──────┬──────┘
                │             │
    sendRequest │             │ subscribe
                ▼             ▼
          ┌──────────┐  ┌──────────────┐
          │ EMSX 受理 │  │ EMSX blotter │
          │ （回执）  │  │ （当前状态）  │
          └──────────┘  └──────────────┘
```

### 输入代码

```python
# R 平面：发一条命令
session.sendRequest(route_request, correlationId=request_cid)

# S 平面：订一块状态看板
session.subscribe(order_topic, correlationId=sub_cid)
```

### 输出结果

```text
R 平面返回：
    RESPONSE / ErrorInfo
    → 只回答「命令是否被受理」

S 平面持续推送：
    SUBSCRIPTION_DATA
    → 回答「订单/路由现在是什么状态」
```

### 解释（5W1H + 关联）

- **What**：EMSX 同时提供命令通道与状态通道，两者独立。
- **Why**：命令需要低延迟、一次性回执；状态需要持续、增量、可复制。用一套机制同时做两件事，会又慢又容易漏。
- **Who**：客户端同时使用两条通道；EMSX 是状态的所有者。
- **When**：命令在用户动作时发送；状态从订阅开始持续推送。
- **Where**：同一个 `Session`，但 `sendRequest` 与 `subscribe` 是两种不同机制。
- **How**：R 用请求/响应，S 用订阅/事件；两者不保证先后。

**关联**：这条「命令与状态分离」是后面所有内容的地基。  
第 2 轮的冲突恢复、第 3 轮的对账幂等，都是在这两条通道之间做文章。

【自测重点】响应是「收件回执」，不是「物流轨迹」。

---

## 知识点 2：五个对象

### 时序图 / 流程图 / 逻辑链

```text
Session（一条到 Bloomberg 的连接）
  └─ Service（//blp/emapisvc，EMSX 能力）
       ├─ Request  ──sendRequest──▶  EMSX
       └─ Subscription ◀──push─────  EMSX

收到的一次推送：
Event（一次收件批次）
  └─ Message（一条消息，例如「订单 4116181 更新了」）
       └─ Element（一个字段，例如 EMSX_STATUS = WORKING）
```

### 输入代码

```python
import blpapi

options = blpapi.SessionOptions()
options.setServerHost("localhost")
options.setServerPort(8194)

session = blpapi.Session(options)
session.start()
session.openService("//blp/emapisvc")

service = session.getService("//blp/emapisvc")
request = service.createRequest("RouteEx")
request.set("EMSX_SEQUENCE", 4116181)
```

### 输出结果

```text
Session: 已连接
Service: //blp/emapisvc
Request: RouteEx
Element: EMSX_SEQUENCE = 4116181
```

### 解释（5W1H + 关联）

- **What**：`Session` 是连接，`Service` 是能力，`Request` 是命令，`Subscription` 是状态流；`Event → Message → Element` 是推送的三层结构。
- **Why**：blpapi 用对象模型把「连接、服务、请求、事件」分开，避免把所有东西塞进一个 socket。
- **Who**：客户端创建 `Session` 和 `Request`；EMSX 产生 `Event`。
- **When**：连接时建 `Session`；发命令时建 `Request`；订阅时建 `Subscription`；收到推送时遍历 `Event/Message/Element`。
- **Where**：`Session` 在客户端进程；`Service` 在 Bloomberg 侧；`Request/Subscription` 是客户端句柄。
- **How**：先 `start()`，再 `openService()`，再 `createRequest()` 或 `subscribe()`。

**关联**：理解 `Event → Message → Element`，才能看懂为什么代码里总是三层循环。  
后面讲 `EVENT_STATUS`、`API_SEQ_NUM`，都是 `Element` 层面的字段。

---

## 知识点 3：请求生命周期与三种结果

### 时序图 / 流程图 / 逻辑链

```text
sendRequest(correlationId=C1)
        │
        ├─ PARTIAL_RESPONSE × N ──▶ RESPONSE ──▶ ACCEPTED
        │                                        （拿到身份编号）
        │
        ├─ ErrorInfo ─────────────────────────▶ REJECTED
        ├─ 服务端 TIMEOUT ────────────────────▶ REJECTED
        │                                        （明确未执行）
        │
        └─ 客户端 Event.TIMEOUT ──────────────▶ UNKNOWN
                                                 （可能已执行）
```

### 输入代码

```python
cid = blpapi.CorrelationId()
session.sendRequest(request, correlationId=cid)

while True:
    event = session.nextEvent(1000)

    if event.eventType() in (blpapi.Event.PARTIAL_RESPONSE, blpapi.Event.RESPONSE):
        for msg in event:
            if cid.value() in [c.value() for c in msg.correlationIds()]:
                handle_response(msg)
        if event.eventType() == blpapi.Event.RESPONSE:
            break
    elif event.eventType() == blpapi.Event.TIMEOUT:
        raise TimeoutUnknown(cid)
```

### 输出结果

```text
成功：
    RESPONSE: EMSX_SEQUENCE=4116181, EMSX_ROUTE_ID=7

明确拒绝：
    ErrorInfo: ERROR_CODE=..., ERROR_MESSAGE=...

客户端超时：
    Event.TIMEOUT → outcome = unknown
```

### 解释（5W1H + 关联）

- **What**：一条命令只有三种结果：受理、拒绝、未知。
- **Why**：网络和队列会丢响应；把「未知」误当「失败」会导致重复下单。
- **Who**：客户端负责区分三种结果；EMSX 只返回受理/拒绝。
- **When**：每次 `sendRequest` 之后。
- **Where**：`Event.RESPONSE` / `ErrorInfo` / `Event.TIMEOUT`。
- **How**：用 `CorrelationID` 把响应和请求配对；超时不要直接重发。

**关联**：第 3 轮的 `UNKNOWN` 状态机，就是从这里长出来的。  
两种超时不是一回事：服务端 `TIMEOUT` 是明确拒绝，客户端 `Event.TIMEOUT` 是结果未知。

【自测重点】`CorrelationID` 只回答「这是哪次请求的回执」，不回答「这是哪笔订单」。

---

## 知识点 4：订阅生命周期与 EOI

### 时序图 / 流程图 / 逻辑链

```text
        subscribe(/order 或 /route)
                    │
                    ▼
        ┌───────────────────────┐
        │ SubscriptionStarted   │
        └───────────┬───────────┘
                    │
                    ▼
        ┌───────────────────────┐
        │ INIT_PAINT(4) × N     │  逐笔快照
        └───────────┬───────────┘
                    │
                    ▼
        ┌───────────────────────┐
        │ End of Initial Paint  │  ← 副本提交点
        │ (11)                  │
        └───────────┬───────────┘
                    │
                    ▼
        ┌───────────────────────┐
        │ New(6) / Update(7) /  │
        │ Delete(8)             │
        │ + Heartbeat(1) 每秒   │
        └───────────────────────┘
```

### 输入代码

```python
session.subscribe(order_topic, correlationId=blpapi.CorrelationId(98))

while True:
    event = session.nextEvent()
    if event.eventType() == blpapi.Event.SUBSCRIPTION_DATA:
        for msg in event:
            status = msg.getElementAsInt32("EVENT_STATUS")

            if status == 4:      # INIT_PAINT：全量快照中的一行
                stage_paint(msg)
            elif status == 11:   # EOI：初始快照结束
                commit_staging()
            elif status in (6, 7, 8):
                apply_delta(msg)  # NEW / UPDATE / DELETE
            elif status == 1:
                touch_heartbeat() # 只更新存活时间
```

### 输出结果

```text
EVENT_STATUS=4   INIT_PAINT    逐笔快照
EVENT_STATUS=11  EOI           快照发完，副本可提交
EVENT_STATUS=6   NEW           新订单/新路由
EVENT_STATUS=7   UPDATE        字段变化
EVENT_STATUS=8   DELETE        滚出 blotter
EVENT_STATUS=1   HEARTBEAT     每秒存活信号
```

### 解释（5W1H + 关联）

- **What**：订阅先发全量快照（`INIT_PAINT`），再发增量（`New/Update/Delete`），`EOI` 是快照结束标记。
- **Why**：让客户端可以复制一份本地状态，而不是每次查询全量。
- **Who**：EMSX 推送；客户端负责合并、提交、检测缺口。
- **When**：订阅开始到 EOI 是快照阶段；EOI 之后是增量阶段。
- **Where**：`SUBSCRIPTION_DATA` 事件里，按 `EVENT_STATUS` 分派。
- **How**：`EOI` 之前不对外承诺状态；`EOI` 之后才进入「可信 + 增量」。

**关联**：第 2 轮的「墓碑、乱序、缺号」，全部建立在「快照 + 增量日志」这个模型上。  
`Update(7)` 只带动态字段，所以「字段缺席 ≠ 变空」；`0` 是合法值。

【自测重点】EOI 是「快照拍完的快门」，不是「相机开机」。

---

## 知识点 5：五个编号

### 时序图 / 流程图 / 逻辑链

```text
CorrelationID    信封号    这一条请求/这一条订阅
EMSX_SEQUENCE    订单号    订单的业务身份
EMSX_ROUTE_ID    子单号    只在父订单内唯一
API_SEQ_NUM      日志号    订阅流的事件序号
EMSX_REQUEST_SEQ 指令号    客户端命令序号

（REF_ID 是第六个：客户端自己的便签号，不属于 EMSX 编号体系，第 3 轮展开。）
```

### 输入代码

```python
print(msg.getElementAsInt32("EMSX_SEQUENCE"))
print(msg.getElementAsInt32("EMSX_ROUTE_ID"))
print(msg.getElementAsInt32("API_SEQ_NUM"))
ref = msg.getElementAsString("EMSX_ROUTE_REF_ID") if msg.hasElement("EMSX_ROUTE_REF_ID") else ""
```

### 输出结果

```text
EMSX_SEQUENCE      = 4116181
EMSX_ROUTE_ID      = 7
API_SEQ_NUM        = 42
EMSX_ROUTE_REF_ID  = "route-20261110-0001"
```

### 解释（5W1H + 关联）

- **What**：五种编号，作用域和用途不同。
- **Why**：混用会导致「用信封号找订单」「用 route id 当全局主键」这类错误。
- **Who**：`CorrelationID` 客户端生成；`EMSX_SEQUENCE` / `EMSX_ROUTE_ID` / `API_SEQ_NUM` 由 EMSX 生成；`EMSX_REQUEST_SEQ` / `REF_ID` 由客户端生成。
- **When**：请求/响应时用 `CorrelationID`；订阅合并时用 `EMSX_SEQUENCE` + `EMSX_ROUTE_ID`；检测缺口用 `API_SEQ_NUM`；对账用 `REF_ID`。
- **Where**：请求侧 vs 订阅侧 vs 本地。
- **How**：业务键做索引，日志号做顺序，信封号只做配对，便签号做跨通道关联。

**关联**：第 3 轮会展开 `EMSX_REQUEST_SEQ` 与 `REF_ID`。  
现在先记住三个组合：

```text
订单身份 = EMSX_SEQUENCE
路由身份 = EMSX_SEQUENCE + EMSX_ROUTE_ID
成交身份 = 上面两个 + EMSX_FILL_ID
```

【自测重点】`CorrelationID`、`API_SEQ_NUM`、`EMSX_REQUEST_SEQ` 都不是订单号。

---

## 知识点 6：副本模型

### 时序图 / 流程图 / 逻辑链

```text
   EMSX blotter（源）
        │
        │  ① 全量快照：INIT_PAINT(4)
        │  ② 提交点：EOI(11)
        ▼
   本地副本
        │
        │  ③ 增量：New(6) / Update(7) / Delete(8)
        │  ④ 日志号：API_SEQ_NUM
        ▼
   可信条件：EOI 之后 + 没有缺号
```

### 输入代码

```python
def apply(msg, seq, last_applied):
    if seq == last_applied + 1:
        merge(msg)
        return seq
    if seq <= last_applied:
        return last_applied          # 重复/迟到，丢弃
    raise GapDetected(seq)           # 缺号：标记 degraded，resync
```

### 输出结果

```text
last=41, seq=42 → apply，last=42
last=42, seq=41 → discard，last=42
last=42, seq=44 → GapDetected → resync
```

### 解释（5W1H + 关联）

- **What**：客户端维护的是 EMSX blotter 的本地副本，不是「一堆孤立的订单对象」。
- **Why**：订阅是复制日志；只有按日志顺序应用，副本才和源一致。
- **Who**：客户端负责合并、排序、检测缺口、重同步。
- **When**：从订阅开始到断线；`EOI` 是快照提交点。
- **Where**：本地内存/DB；按业务键建索引，按 `API_SEQ_NUM` 排序。
- **How**：快照 + 增量 + 日志号；缺号就 resync，不继续用旧副本。

**关联**：第 2 轮的「重复/乱序/缺号/墓碑/重连」都是这个模型的展开。  
第 3 轮的「对账」也是拿本地副本和 EMSX 状态做比较。

【自测重点】缺号不是「慢一点」，是「账本缺页」；继续用旧副本会永久带着空洞。

---

## 自测重点卡片

```text
① 两条通道：命令走 R，状态走 S；响应不是状态。
② 五个对象：Session → Service → Request/Subscription；
   Event → Message → Element。
③ 三种结果：受理、拒绝、未知；客户端超时 = 未知。
④ 订阅生命周期：INIT_PAINT(4) → EOI(11) → 6/7/8 + 心跳(1)。
⑤ EOI 是提交点；EOI 之前副本是半成品。
⑥ Update 只带动态字段：缺席 ≠ 变空；0 是合法值。
⑦ 五个编号：信封号、订单号、子单号、日志号、指令号/便签号。
⑧ 副本模型：快照 + 增量 + 日志号；缺号就 resync。
```

---

## 本轮自测

1. 为什么 EMSX 需要两条通道？只用一条会怎样？
2. `Session`、`Service`、`Request`、`Subscription` 各是什么？
3. 一条请求的三种结果是什么？为什么响应不是状态？
4. `INIT_PAINT`、`EOI`、`New/Update/Delete`、`Heartbeat` 各是什么？
5. 为什么 EOI 是「副本提交点」？
6. 五个编号分别是什么？哪个是业务键、哪个是日志号？
7. 为什么 `Update` 里没出现的字段不能当空？`0` 为什么是合法值？
8. 客户端在维护什么？缺号为什么不能继续用旧副本？

> 本轮只问这一次。答不出或答错，下一轮开头会详细解答，然后直接推进到第 2 轮，不反复考。

---

# 重启版第 2 轮：冲突与恢复

## 本轮清单

1. 同一条事件收到两次，为什么不能"再写一遍就完了"？
2. 事件乱序到达，为什么不能"谁后到谁生效"？
3. 日志号缺号，为什么不能"等下一跳补上"？
4. 已删除的订单，为什么会被一条迟到事件"复活"？
5. 快照还在传输时，为什么不能把半份看板给用户看？
6. 断线重连后，为什么旧日志号不能直接沿用？

---

## 上一轮自测总结+解释

本轮没收到作答，按约定直接给标准答案；不重复考，讲完即进入第 2 轮。

```text
1. 两条通道
   R = 命令总线，只回答「受理/拒绝」；S = 复制日志，承载状态。
   只用 R：要轮询，慢且漏状态；只用 S：只能看，不能下单/改单/撤单。

2. 七个对象
   Session 连接 → Service 能力（//blp/emapisvc）
   → Request 一条命令 / Subscription 一条状态流
   → Event 一次收件批次 → Message 一条消息 → Element 一个字段。

3. 三种结果
   ACCEPTED（RESPONSE）、REJECTED（ErrorInfo / 服务端 TIMEOUT）、
   UNKNOWN（客户端 Event.TIMEOUT）。
   响应只证明命令入队或被拒，不证明订单状态；状态只从 S 平面来。

4. 订阅生命周期
   INIT_PAINT(4) 全量快照逐条 → EOI(11) 快照结束
   → NEW(6) / UPDATE(7) / DELETE(8) 增量 → HEARTBEAT(1) 每秒存活。

5. EOI 是提交点
   EOI 前快照还在传输，副本只是半成品；EOI 后快照完整，
   后续增量才能无缝衔接，所以 EOI 是「可以对外承诺」的那一刻。

6. 五个编号
   CorrelationID    信封号，配对请求/响应
   EMSX_SEQUENCE    订单业务键
   EMSX_ROUTE_ID    子单号，只在父订单内唯一
   API_SEQ_NUM      订阅日志号，做排序与缺口检测
   EMSX_REQUEST_SEQ 客户端命令序号
   业务键 = EMSX_SEQUENCE（路由是 EMSX_SEQUENCE + EMSX_ROUTE_ID）；
   日志号 = API_SEQ_NUM。REF_ID 是第六个，第 3 轮展开。

7. 缺席 ≠ 变空
   Update 只带发生变化的字段。字段没出现 = 这次没变；
   出现 0 = 真的变成 0。把缺席当空，会把 WORKING=0 这类合法值写丢。

8. 副本模型
   客户端维护的是 EMSX blotter 的本地副本。
   缺号 = 中间有事件没收到 = 账本缺页；继续用旧副本，
   后续所有判断（能不能改、能不能撤）都建立在错误状态上，只能 resync。
```

一句话总结：**R 只给回执，S 才是状态；副本 = 快照 + 增量 + 日志号；EOI 之前不算数。**

---

## 知识点 1：重复

### 时序图 / 流程图 / 逻辑链

```text
同一事件到达两次：
	seq=42 Update WORKING=2
	seq=42 Update WORKING=2   ← 重复
按日志号去重：
	last=41 → 42 应用，last=42
	再来 42 → 42 <= last → 丢弃
```

```text
重复的来源：
	① 断线重连后服务端重放
	② 网络层重传
	③ 客户端自己重复订阅
	④ 同一 session 上多条订阅重叠
```

### 输入代码

```python
def on_event(msg, seq, state):
    if seq <= state.last_seq:
        state.duplicates += 1
        return                  # 重复或迟到，直接丢弃
    state.last_seq = seq
    merge(msg, state)
```

### 输出结果

```text
seq=41 → apply，last=41
seq=42 → apply，last=42
seq=42 → drop（duplicate），last=42
seq=43 → apply，last=43
```

### 解释（5W1H + 关联）

- **What**：同一日志号的事件可能到达多次。
- **Why**：重连重放、网络重传、重复订阅都会造成重复。
- **Who**：客户端负责去重；EMSX 不保证"每条只送一次"。
- **When**：每次收到 `SUBSCRIPTION_DATA` 时。
- **Where**：按 `API_SEQ_NUM` 去重，不按业务键。
- **How**：维护 `last_seq` 水位线，`seq <= last_seq` 即丢弃。

**关键区分**：`Update` 是绝对值，所以"把同一个值再写一遍"通常无害；但**副作用不是幂等的**——累计成交量、发通知、写审计、触发风控，重复执行会多算一次。去重必须发生在副作用之前。

**关联**：与知识点 3 的缺号是一对：一个多、一个少，检测都靠日志号。业务键相同不代表是同一条事件（同一订单会收到多条 Update）。

【自测重点】去重键是日志号，不是业务键；去重必须挡在副作用之前。

---

## 知识点 2：乱序

### 时序图 / 流程图 / 逻辑链

```text
产生顺序：42(WORKING) → 43(FILLED)
到达顺序：43(FILLED) → 42(WORKING)

若「谁后到谁生效」：
	先写 FILLED，再写 WORKING → 终态 WORKING（错）

若按日志号比较：
	43 应用，last=43
	42 到达：42 < 43 → 丢弃 → 终态 FILLED（对）
```

### 输入代码

```python
def apply_update(msg, seq, state):
    if seq <= state.last_seq:
        return                  # 迟到事件，丢弃
    state.last_seq = seq
    for f in msg:
        state.fields[f.name()] = f.value()
```

### 输出结果

```text
到达 43 → apply，last=43，status=FILLED
到达 42 → drop，last=43，status=FILLED
```

### 解释（5W1H + 关联）

- **What**：事件可能不按产生顺序到达。
- **Why**：重连重叠、多路复用、客户端本地队列都会打乱顺序。
- **Who**：客户端负责排序或丢弃迟到事件。
- **When**：应用每条增量之前。
- **Where**：用 `API_SEQ_NUM` 与本地水位线比较。
- **How**：`seq <= last_seq` 丢弃；否则应用并推进水位线。

**文档事实 vs 代码事实**：文档说 `API_SEQ_NUM` 用于排序与缺口检测；代码里 `detect_seq_gap(last, current)` 只判断"是否跳号"，并不修复已经错序应用的状态。**水位线只能防迟到，不能倒带**。一旦怀疑已经按错序写过，唯一可靠恢复是 resync，而不是"再补一条"。

**关联**：知识点 1（重复）和知识点 3（缺号）共用同一条水位线。

【自测重点】乱序不是"覆盖一下就好"；丢弃迟到事件的前提是更新的那条已经应用过。

---

## 知识点 3：缺号

### 时序图 / 流程图 / 逻辑链

```text
last=41，收到 44
	→ 42、43 丢了
	→ degraded=True
	→ 停用副本对外服务
	→ resync：重新订阅 → INIT_PAINT → EOI → 新基线
```

```text
为什么不能"等下一跳补上"：
	42/43 可能是 Delete，也可能是状态跃迁；
	下一跳只带最新值，补不回"中间发生过什么"，
	更补不回"哪一行被删了"。
```

### 输入代码

```python
def detect_gap(last_seen, current):
    return current > last_seen + 1

if detect_gap(state.last_seq, seq):
    state.degraded = True
    schedule_resync(stream)     # 必须被调度/await，不能只创建协程
    return
```

### 输出结果

```text
last=41，seq=44 → gap=True → degraded=True → resync
resync 完成：INIT_PAINT × N → EOI(11) → degraded=False，last=新基线
```

### 解释（5W1H + 关联）

- **What**：日志号跳号表示中间事件缺失。
- **Why**：订阅是复制日志；缺一页，副本就不再等于源。
- **Who**：客户端负责检测并触发重建。
- **When**：每次应用增量前。
- **Where**：`detect_seq_gap` + degraded 标志。
- **How**：标记不可信 → 停止对外提供状态 → 重新订阅 → 等 EOI → 换基线。

**操作纪律**：降级期间，旧副本不得用于下单前校验、不得对外报"当前状态"、不得据此判断"能不能撤"。resync 是唯一修复；单条查询不能代替，因为它看不到中间的 Delete。

**关联**：知识点 4（墓碑）、知识点 6（重连门禁）都在处理同一种"基线失效"。

【自测重点】缺号的处理是"标记不可信 + 重建"，不是"等下一跳补齐"。

---

## 知识点 4：墓碑

### 时序图 / 流程图 / 逻辑链

```text
seq=50 Delete(EMSX_SEQUENCE=4116181)
seq=51 Update(EMSX_SEQUENCE=4116181)   ← 迟到/重放

若直接按 Update 合并：
	行已被删，合并逻辑可能重新插入 → 已删订单复活

有墓碑：
	tombstones[4116181] = 50
	Update 到达 → 键在墓碑里 → 丢弃
	直到下一次 EOI（新基线）才清空墓碑
```

### 输入代码

```python
def on_delete(msg, seq, state):
    key = business_key(msg)
    state.rows.pop(key, None)
    state.tombstones[key] = seq      # 墓碑：记住它被删过

def on_update(msg, seq, state):
    key = business_key(msg)
    if key in state.tombstones:
        return                        # 已删除的键，不复活
    state.rows[key] = merge(state.rows.get(key), msg)
```

### 输出结果

```text
seq=50 Delete(4116181) → 行删除，tombstone=50
seq=51 Update(4116181) → 丢弃
EOI 新基线提交 → tombstones 清空
```

### 解释（5W1H + 关联）

- **What**：Delete 之后要留"墓碑"，而不是让行彻底消失。
- **Why**：乱序与重放会让已删的键再次出现；没有墓碑就会被复活。
- **Who**：客户端维护墓碑。
- **When**：处理 Delete 时写入；处理同键增量时检查。
- **Where**：按业务键索引的墓碑表。
- **How**：删除写墓碑；同键 Update/New 先查墓碑；新基线（EOI）后清空。

**边界**：墓碑不是永久的。resync 得到的新快照是权威：快照里没有、EOI 已过，就说明它确实不在了，墓碑可以丢。反过来，EOI 之前不能清。

**关联**：知识点 3（缺号恢复会重建基线）、知识点 5（EOI 是提交点）。

【自测重点】Delete 之后同键的 Update 必须丢弃；清墓碑只在 EOI 之后。

---

## 知识点 5：INIT_PAINT 竞争

### 时序图 / 流程图 / 逻辑链

```text
subscribe
	├─ INIT_PAINT(4) 逐笔…
	├─ 期间可能夹杂增量（待确认假设）
	└─ EOI(11)

若 EOI 前就对外可见：
	用户看到半份 blotter
	→ 可能基于缺失的行做决策（漏撤、漏改、误判敞口）

正确：
	staging 区接收快照
	EOI 到达 → 原子切换
	切换后才对外提供状态
```

### 输入代码

```python
def on_event(msg, state):
    st = msg.getElementAsInt32("EVENT_STATUS")

    if st == 4:                       # INIT_PAINT
        state.staging[business_key(msg)] = row(msg)
    elif st == 11:                    # EOI
        state.rows = state.staging
        state.staging = {}
        state.ready = True
    elif st in (6, 7, 8) and state.ready:
        apply_delta(msg, state)       # EOI 之后才接增量
```

### 输出结果

```text
EOI 前：rows 仍是旧基线（或空），ready=False
EOI 时：staging 原子替换 rows，ready=True
EOI 后：6/7/8 正常应用
```

### 解释（5W1H + 关联）

- **What**：快照是分批到达的，EOI 才是"拍完"。
- **Why**：半份快照看起来像"完整但少了几行"，比空白更危险。
- **Who**：客户端负责 staging 与原子切换。
- **When**：订阅开始到 EOI。
- **Where**：staging 区 + ready 标志。
- **How**：EOI 前只写 staging；EOI 时一次性替换；EOI 后才接增量。

**待确认假设**：EOI 之前是否可能收到 `New/Update/Delete`，以及这些增量的 `API_SEQ_NUM` 如何与快照排序，文档没有给出明确保证。保守做法是缓冲，EOI 后按日志号应用；这也意味着客户端不能假设"快照期间没有并发变更"。

**关联**：知识点 6（重连后同样要先等 EOI）。

【自测重点】EOI 之前不做原子切换，不对外承诺"完整"。

---

## 知识点 6：重连门禁

### 时序图 / 流程图 / 逻辑链

```text
旧 session：last_seq = 900
断线
新 session：API_SEQ_NUM 可能从 1 重新开始

若沿用 900：
	1 <= 900 → 全部被当重复丢弃 → 副本永远不再更新（静默失效）

正确：
	连接 → 订阅 → 丢弃旧水位 → INIT_PAINT + EOI → 新基线 → 恢复服务
```

### 输入代码

```python
def on_reconnect(state):
    state.ready = False
    state.last_seq = 0          # 新 session 的日志号从头开始
    state.staging = {}
    resubscribe(state.stream)
```

### 输出结果

```text
reconnect → ready=False，last_seq=0
INIT_PAINT × N → staging
EOI → ready=True，以新基线的日志号重新起算
```

### 解释（5W1H + 关联）

- **What**：重连会开一个新 session，日志号不能跨 session 比较。
- **Why**：`API_SEQ_NUM` 是会话作用域的；旧水位对新 session 没有意义。
- **Who**：客户端负责重置水位与门禁。
- **When**：每次重连成功后、重新订阅前。
- **Where**：连接状态机 + 水位线。
- **How**：`ready=False`、`last_seq=0`、清 staging → 订阅 → 等 EOI → 恢复。

**文档事实 vs 待确认假设**：文档只说明 `API_SEQ_NUM` 每事件递增，没有明确"重连后是否重置""作用域是 per-subscription 还是 session-wide"。无论哪种实现，**跨 session 比较都不成立**，所以门禁策略不依赖这个未定项。

**关联**：知识点 3（缺号）、知识点 5（EOI 提交点）；第 3 轮的 `UNKNOWN` 对账也依赖"重连后先重建基线"。

【自测重点】跨 session 不比较 `API_SEQ_NUM`；重连后必须等 EOI 再恢复服务。

---

## 自测重点卡片

```text
① 去重键是日志号；去重挡在副作用之前。
② 乱序用 last_seq 丢迟到；水位线不能倒带。
③ 缺号 = 账本缺页 → degraded + resync，不能等下一跳。
④ 降级期间不对外提供状态、不做下单前校验。
⑤ Delete 留墓碑；同键 Update 不复活；EOI 后才清墓碑。
⑥ EOI 前只写 staging；EOI 时原子切换；之前不承诺完整。
⑦ 重连 = 新 session：ready=False、last_seq=0、等 EOI。
⑧ 跨 session 不比较 API_SEQ_NUM。
```

---

## 本轮自测

1. 同一条事件收到两次，为什么不能"再写一遍就完了"？
2. 事件乱序到达，为什么不能"谁后到谁生效"？
3. 日志号缺号，为什么不能"等下一跳补上"？
4. 已删除的订单，为什么会被一条迟到事件"复活"？墓碑什么时候清？
5. 快照还在传输时，为什么不能把半份看板给用户看？
6. 断线重连后，为什么旧日志号不能直接沿用？
7. 降级期间，哪些操作必须停？
8. 为什么"补一条查询"不能代替 resync？

> 本轮只问这一次。答不出或答错，下一轮开头会详细解答，然后直接推进到第 3 轮，不反复考。

---

# 重启版第 3 轮：命令侧的对账与幂等

## 本轮清单

1. 命令侧为什么也要编号？`EMSX_REQUEST_SEQ` 到底是不是幂等键？
2. 请求侧的 `EMSX_ORDER_REF_ID` 和订阅侧的 `EMSX_ORD_REF_ID` 是同一个东西吗？
3. 客户端超时（`UNKNOWN`）之后，正确的收场顺序是什么？
4. 命令重复的三个来源是什么？为什么不能靠"用户不会点两次"？
5. 意图账本为什么必须在发送前落盘，而不是收到响应后再记？
6. 仓库现有实现里，哪些地方已经做了，哪些还漏着？

---

## 上一轮自测总结+解释

本轮没收到作答，按约定直接给标准答案；不重复考，讲完即进入第 3 轮。

```text
1. 重复为什么不能「再写一遍就完了」
   Update 是绝对值，重复写通常不改值；但副作用不幂等：
   累计成交量、发通知、写审计、触发风控，会多算一次。
   去重键是 API_SEQ_NUM，且必须在副作用之前挡掉。

2. 乱序为什么不能「谁后到谁生效」
   后到的可能是旧状态（42 WORKING 晚于 43 FILLED 到），
   覆盖会把终态写回 WORKING。按 last_seq 丢弃迟到事件；
   水位线只能防迟到，不能倒带，怀疑已错序就只能 resync。

3. 缺号为什么不能「等下一跳补上」
   跳掉的可能是 Delete 或关键状态跃迁；下一跳只带最新值，
   补不回中间发生过什么，更补不回哪一行被删了。

4. 已删订单为什么复活 / 墓碑何时清
   Delete 后行消失，迟到的 Update 走「插入或合并」就会复活。
   所以删除要留墓碑，同键事件先查墓碑；
   墓碑到下一次 EOI（新基线）才清。

5. 快照传输中为什么不能给用户看
   半份快照看起来像「完整但少了几行」，比空白更危险；
   用户可能基于缺失行漏撤、漏改、误判敞口。
   EOI 前只写 staging，EOI 时原子切换。

6. 重连为什么不能沿用旧日志号
   新 session 的 API_SEQ_NUM 可能从头开始，
   1 <= 旧水位 900 → 全部被当重复丢弃，副本静默停更。
   重连必须 ready=False、last_seq=0，等 EOI 再恢复。

7. 降级期间必须停什么
   停对外提供状态、停下单前校验（可用性/敞口/重复判断）、
   停据此判断能否改撤；只保留只读的「不可用」提示。

8. 为什么补一条查询不能代替 resync
   查询只回答「现在是什么」，不回答「中间删了什么、跳过了什么」；
   副本要的是完整日志 + 基线，不是某一时刻的切片。
```

一句话总结：**多、少、乱、删、半、断——六种冲突都指向同一件事：副本要么完整可信，要么重建，不能凑合。**

---

## 知识点 1：命令侧为什么也要编号

### 时序图 / 流程图 / 逻辑链

```text
用户点击「下单」
	│
	├─ 客户端生成 REF_ID（自己的便签）
	├─ 分配 EMSX_REQUEST_SEQ = N（命令序号）
	├─ sendRequest(correlationId=C1)
	│
	├─ 网络抖动 / 客户端超时
	│       │
	│       └─ 重发？——重发就可能下两单
	│
	└─ 需要一个「这次意图」的稳定标识，才能：
	        ① 去重（同一意图不重复执行）
	        ② 对账（响应/订阅/查询都指回同一次意图）
	        ③ 审计（事后能说清「谁在什么时候想做什么」）
```

```text
三个编号各管一段：
	CorrelationID    管「这一次传输」——响应配对
	EMSX_REQUEST_SEQ 管「这一次意图」——客户端命令序号
	REF_ID           管「跨平面对账」——请求侧与订阅侧的便签
```

### 输入代码

```python
# 仓库现状（backend/api/services/bloomberg/request_handler.py）
_emsx_request_seq = 0

def _next_request_seq(self) -> int:
    self._emsx_request_seq += 1
    return self._emsx_request_seq

# route_order 中写入请求
request.set("EMSX_REQUEST_SEQ", self._next_request_seq())
```

### 输出结果

```text
第 1 次下单：EMSX_REQUEST_SEQ = 1
第 2 次下单：EMSX_REQUEST_SEQ = 2
进程重启后（已持久化）：从 3 continue
进程重启后（未持久化）：又从 1 开始  ← 风险点
```

### 解释（5W1H + 关联）

- **What**：`EMSX_REQUEST_SEQ` 是客户端命令序号，随每条下单/改单/撤单请求递增。
- **Why**：客户端需要区分「同一次意图的重发」与「两次真实的新意图」。
- **Who**：客户端生成并持久化；EMSX 是否消费它做幂等，文档没有定义。
- **When**：每次发命令前分配；在收到明确结果后固化。
- **Where**：请求字段；本地账本；审计日志。
- **How**：单调递增 + 持久化 + 重启恢复。

**文档事实**：`EMSX_REQUEST_SEQ` 在官方文档里**没有语义定义**，只出现在示例代码中（且多数被注释掉），不在 Elements 表与字段元数据里。  
**代码事实**：本仓库把它当单调递增序号，用于请求去重与审计（`_next_request_seq`、`restore_request_seq`）。  
**待确认假设**：EMSX 服务端是否用它做幂等键——**不能假设是**。若服务端不认，它只是客户端自己的序号；真正的幂等仍要客户端自己做。

**关联**：知识点 3（UNKNOWN 对账）、知识点 5（意图账本）。

【自测重点】`EMSX_REQUEST_SEQ` 是客户端序号，不是已被证实的服务端幂等键。

---

## 知识点 2：两个 REF_ID 与跨平面对账

### 时序图 / 流程图 / 逻辑链

```text
请求侧（R）                          订阅侧（S）
	EMSX_ORDER_REF_ID      ──?──▶      EMSX_ORD_REF_ID
	EMSX_ROUTE_REF_ID      ──?──▶      EMSX_ROUTE_REF_ID

	「?」表示：文档没有保证两边值一定相等，
	          字段名也不一致（ORDER vs ORD）。
```

```text
可靠程度排序：
	业务键（EMSX_SEQUENCE / + EMSX_ROUTE_ID）  ← 最可靠
	REF_ID（若确实回传且相等）                  ← 次可靠
	时间 + 参数模糊匹配                          ← 最后手段
```

### 输入代码

```python
# 请求侧：带上自己的便签
request.set("EMSX_ORDER_REF_ID", "ord-20261116-0001")
request.set("EMSX_ROUTE_REF_ID", "rte-20261116-0001")

# 订阅侧：读回便签（字段名不同）
ref = msg.getElementAsString("EMSX_ORD_REF_ID") if msg.hasElement("EMSX_ORD_REF_ID") else ""
route_ref = msg.getElementAsString("EMSX_ROUTE_REF_ID") if msg.hasElement("EMSX_ROUTE_REF_ID") else ""
```

### 输出结果

```text
请求侧发送：EMSX_ORDER_REF_ID = "ord-20261116-0001"
订阅侧返回：EMSX_ORD_REF_ID   = "ord-20261116-0001"   ← 可能相等，也可能为空/不同
```

### 解释（5W1H + 关联）

- **What**：REF_ID 是客户端自己的引用键，用来把请求与订阅/查询对上。
- **Why**：业务键要等 EMSX 分配后才存在；在「刚发出、还没拿到 `EMSX_SEQUENCE`」的窗口里，REF_ID 是唯一的抓手。
- **Who**：客户端生成；EMSX 是否原样回传、回传到哪个字段，文档不一致。
- **When**：发送前写入；收到响应/订阅/查询时读回。
- **Where**：请求字段、订阅字段、查询过滤条件。
- **How**：优先用业务键；REF_ID 作为辅助；两者都不可用时才做模糊匹配。

**文档事实**：  
- 请求侧叫 `EMSX_ORDER_REF_ID`，订阅侧叫 `EMSX_ORD_REF_ID`，字段名不一致。  
- `max_length = 15`；AIM 用户不能使用。  
- 文档对 route ref 的语义描述不一致，**不保证请求侧与订阅侧的值相等**。  

**代码事实**：仓库在订阅侧读 `EMSX_ROUTE_REF_ID`（`subscriptions.py:723`）；查询接口按 `OrderId` / `RouteId` 过滤有明确支持，**按 REF_ID 过滤缺少证据**。  

**结论**：REF_ID 是「尽力而为」的对账键，不能当主键；真正可靠的对账仍要落到 `EMSX_SEQUENCE`（+ `EMSX_ROUTE_ID`）。

**关联**：知识点 3（超时后用 REF_ID 找订单）、第 2 轮知识点 5（业务键）。

【自测重点】REF_ID 字段名两侧不一致、值不保证相等；对账最终要落到业务键。

---

## 知识点 3：UNKNOWN 的收场顺序

### 时序图 / 流程图 / 逻辑链

```text
sendRequest
	│
	├─ RESPONSE ──────────────▶ ACCEPTED（拿到 EMSX_SEQUENCE）
	├─ ErrorInfo ─────────────▶ REJECTED（明确未执行）
	└─ Event.TIMEOUT ─────────▶ UNKNOWN（可能已执行）

UNKNOWN 之后，按顺序收场：
	① 查本地意图账本：这次意图的 REF_ID / 参数 / 时间
	② 查 S 平面副本：有没有 REF_ID 或业务键对应的新行
	③ 查查询接口：按业务键（OrderId / RouteId）拉一次
	④ 仍无法判定 → NEEDS_REVIEW，人工复核
	⑤ 绝不自动重发
```

### 输入代码

```python
# 仓库现状（submission_service.py 的语义）
try:
    result = route_order(...)
except HTTPException as exc:
    if exc.status_code == 504:          # 客户端超时 → 结果未知
        proposal.status = ProposalStatus.NEEDS_REVIEW
        persist_result(proposal, audit_result="unknown")
        return                          # 不抛出，等待对账
    raise
```

### 输出结果

```text
504 → status=NEEDS_REVIEW，audit=unknown
	→ 订单不消失，也不被当成成功
	→ 由对账任务/人工把它推进到 SUBMITTED 或 REJECTED
```

### 解释（5W1H + 关联）

- **What**：客户端超时只说明「没等到回执」，不说明「命令没执行」。
- **Why**：把 UNKNOWN 当失败重发，可能下两单；当成功，可能漏掉一笔没成交的单。
- **Who**：客户端负责对账；人工负责最终裁决。
- **When**：超时后立即标记，异步对账。
- **Where**：意图账本 + 订阅副本 + 查询接口。
- **How**：先本地、再订阅、再查询、最后人工；全程不自动重发。

**代码事实**：  
- `submission_service.py` 对 504 置 `NEEDS_REVIEW`、写审计 `"unknown"`、不重新抛出。  
- `orders_crud.py` 在路由前先写 `audit_log("ROUTE_ORDER", ..., result="PENDING")`；504 时再写 `"unknown"` 并重新抛出，**没有冻结动作**。  
- 非 504 的 `HTTPException` 会把状态置回 `PENDING_CONFIRM`，但**没有回写 `persist_result`**——这是已知缺口。

**关联**：第 2 轮知识点 6（重连先重建基线，否则对账读到的是旧副本）；知识点 5（账本先落盘）。

【自测重点】UNKNOWN 的默认动作是「冻结 + 对账」，不是「重发」。

---

## 知识点 4：命令重复的三个来源

### 时序图 / 流程图 / 逻辑链

```text
来源 ①：客户端重试
	超时 → 自动重发 → 两条请求都到达 EMSX

来源 ②：用户双击
	按钮没禁用 → 两次点击 → 两条请求

来源 ③：网络/中间层重放
	代理重试、消息队列至少一次投递 → 同一条请求到达两次

三种来源的共同点：
	客户端看到的「一次操作」，在服务端可能是「多次执行」
```

```text
幂等的三道闸：
	① 入口闸：按钮/接口去重（同一意图只允许一个在途）
	② 发送闸：EMSX_REQUEST_SEQ / REF_ID 唯一约束
	③ 结果闸：收到响应后按业务键合并，而不是再发一条
```

### 输入代码

```python
def submit_once(intent, ledger):
    if ledger.has_inflight(intent.key):
        raise DuplicateIntent(intent.key)   # 入口闸
    ledger.insert(intent)                    # 先落盘
    send(intent)                             # 再发送
```

### 输出结果

```text
第一次点击：insert + send
第二次点击：has_inflight=True → 拒绝，不产生第二条请求
```

### 解释（5W1H + 关联）

- **What**：重复可能来自客户端、用户、网络三层。
- **Why**：任何一层都可能重放；只防一层不够。
- **Who**：客户端负责入口闸与发送闸；服务端是否幂等未知。
- **When**：提交前、发送前、收到结果后。
- **Where**：API 入口、意图账本、结果合并逻辑。
- **How**：唯一约束 + 在途标记 + 业务键合并。

**为什么不能靠“用户不会点两次”**：这是把系统正确性寄托在人的行为上。网络重试和代理重放更不受控。

**关联**：知识点 1（命令序号）、知识点 5（账本）。

【自测重点】重复有三个来源；幂等要在入口、发送、结果三处都设闸。

---

## 知识点 5：意图账本

### 时序图 / 流程图 / 逻辑链

```text
提交意图
	│
	├─ ① 写账本：PENDING_CONFIRM（含 REF_ID、参数、时间）
	│        ← 必须在发送之前
	├─ ② 分配并持久化 EMSX_REQUEST_SEQ
	├─ ③ 发送（CONFIRMING）
	│
	├─ 成功 ──▶ SUBMITTED（记录 EMSX_SEQUENCE / EMSX_ROUTE_ID）
	├─ 明确拒绝 ▶ REJECTED
	└─ 超时 ──▶ NEEDS_REVIEW
	             │
	             └─ 对账后 → SUBMITTED 或 REJECTED
```

### 输入代码

```python
# 仓库现状（submission_service.py 的状态枚举）
class ProposalStatus(str, Enum):
    PENDING_CONFIRM = "PENDING_CONFIRM"
    CONFIRMING      = "CONFIRMING"
    SUBMITTED       = "SUBMITTED"
    NEEDS_REVIEW    = "NEEDS_REVIEW"
    REJECTED        = "REJECTED"
```

### 输出结果

```text
PENDING_CONFIRM → CONFIRMING → SUBMITTED
                            ├→ NEEDS_REVIEW →（对账）→ SUBMITTED / REJECTED
                            └→ REJECTED
```

### 解释（5W1H + 关联）

- **What**：意图账本记录「客户端打算做什么」，不是「EMSX 已经做了什么」。
- **Why**：进程崩溃/超时后，只有账本能证明「我可能发过一条命令」。
- **Who**：客户端写；对账任务读；人工复核。
- **When**：发送之前写入，收到结果后推进状态。
- **Where**：本地数据库（`sub_order_proposals` 表）；审计日志。
- **How**：先写后发；状态机单向推进；超时进 `NEEDS_REVIEW`。

**为什么必须发送前落盘**：若先发后记，进程在「已发送、未记录」窗口崩溃，重启后既不知道发过什么，也无法对账——这笔意图就永久丢失了。同理，`EMSX_REQUEST_SEQ` 也要在发送前持久化；仓库当前是**成功后才 `_persist_seq`**，超时的那条序号不会被记住，重启后可能被复用（P1 缺口）。

**关联**：知识点 1（序号持久化）、知识点 3（UNKNOWN 对账）。

【自测重点】账本先写后发；序号先持久化再发送。

---

## 知识点 6：仓库现状对照

### 时序图 / 流程图 / 逻辑链

```text
已做：
	✅ 请求侧单调序号 _next_request_seq
	✅ 重启恢复 restore_request_seq（仅 last_seq > current 时）
	✅ 504 → NEEDS_REVIEW + audit unknown
	✅ 提交前写 audit PENDING
	✅ 订阅侧 detect_seq_gap + resync 回调

还漏：
	⚠ 序号在成功后持久化，超时序号可能被复用
	⚠ resync 回调可能只创建协程而未调度
	⚠ 非 504 HTTPException 未回写 persist_result
	⚠ 504 在 orders_crud 层重新抛出，未冻结
	⚠ 订阅侧 route 合并用真值判断，丢掉合法 0
	⚠ API_SEQ_NUM 水位线可回退（无单调保护）
```

### 输入代码

```python
# 缺口示意：成功后持久化（request_handler.py）
if not error:
    self._persist_seq(seq)      # 超时路径不会走到这里
```

### 输出结果

```text
发送 seq=7 → 超时 → 未持久化
进程重启 → 恢复 last=6 → 下一条又分配 7   ← 序号复用
```

### 解释（5W1H + 关联）

- **What**：仓库已有基本骨架，但持久化时机与降级路径仍有缺口。
- **Why**：这些缺口在正常路径不显形，只在超时、重启、缺号时暴露。
- **Who**：后续迭代按优先级修。
- **When**：本轮的认知用于判断「哪些代码不能信」。
- **Where**：`request_handler.py`、`subscriptions.py`、`submission_service.py`、`orders_crud.py`。
- **How**：先修 P0（resync 未调度、水位线回退、0 值丢失），再修 P1（序号持久化时机、504 冻结、非 504 回写）。

**说明**：本轮只做认知对照，不改代码；具体修复应另开任务/PR，按 `docs/spec/quality-gate.md` 验证。

**关联**：第 2 轮全部知识点；本轮知识点 1–5。

【自测重点】“有骨架”不等于“已闭环”；超时、重启、缺号三条路径要单独验。

---

## 自测重点卡片

```text
① EMSX_REQUEST_SEQ = 客户端命令序号；不是已证实的服务端幂等键。
② 请求侧 EMSX_ORDER_REF_ID ≠ 订阅侧 EMSX_ORD_REF_ID（字段名不同，
   值不保证相等）；对账最终落到业务键。
③ UNKNOWN 的收场：冻结 → 本地账本 → 订阅副本 → 查询 → 人工；
   绝不自动重发。
④ 重复三来源：客户端重试、用户双击、网络重放；三处设闸。
⑤ 意图账本先写后发；序号先持久化再发送。
⑥ 状态机：PENDING_CONFIRM → CONFIRMING → SUBMITTED /
   NEEDS_REVIEW / REJECTED。
⑦ 仓库缺口集中在：序号持久化时机、resync 调度、0 值合并、
   水位线回退、504 冻结。
```

---

## 本轮自测

1. `EMSX_REQUEST_SEQ` 是什么？为什么不能假设它是服务端幂等键？
2. 请求侧 `EMSX_ORDER_REF_ID` 与订阅侧 `EMSX_ORD_REF_ID` 有什么区别？对账为什么不能只靠它？
3. 客户端超时后，正确的收场顺序是什么？为什么不能自动重发？
4. 命令重复的三个来源是什么？幂等闸应该设在哪三处？
5. 意图账本为什么必须在发送前落盘？
6. `EMSX_REQUEST_SEQ` 为什么要在发送前持久化？仓库当前在哪一步持久化？
7. 状态机有哪几个状态？`NEEDS_REVIEW` 的出口是什么？
8. 仓库现有的六处缺口里，哪三处属于 P0？

> 本轮只问这一次。答不出或答错，下一轮开头会详细解答，然后进入第 4 轮（订单/路由状态机与 R/S 驱动的状态跃迁）。

---

# 重启版第 4 轮：订单/路由状态机与 R/S 驱动的跃迁

## 本轮清单

1. 订单状态与路由状态为什么是两套枚举？谁是谁的父级？
2. 哪些跃迁由 R 平面（命令）驱动？哪些由 S 平面（推送）驱动？
3. 哪些跃迁客户端根本观测不到？为什么不能要求"必须看到 SENT 才能看到 WORKING"？
4. 文档里的状态枚举有哪些？哪些只对 E2E / STP / AIM 用户出现？
5. 为什么 `PARTFILL` 与 `PARTFILLED` 都要认？为什么 `ASSIGN` 不在值表却出现在跃迁表？
6. 状态机应该拿来做什么、不该拿来做什么？

---

## 上一轮自测总结+解释

本轮没收到作答，按约定直接给标准答案；不重复考，讲完即进入第 4 轮。

```text
1. EMSX_REQUEST_SEQ 是什么
   客户端命令序号，随每条命令递增。文档没有语义定义，
   只出现在示例代码里，不在 Elements 表与字段元数据中；
   所以不能假设 EMSX 服务端拿它做幂等键，幂等仍要客户端自己做。

2. 两个 REF_ID 的区别
   请求侧 EMSX_ORDER_REF_ID，订阅侧 EMSX_ORD_REF_ID，字段名不同；
   文档不保证两边值相等；max_length=15，AIM 用户不可用。
   它只能当辅助对账键，最终要落到业务键
   （EMSX_SEQUENCE / + EMSX_ROUTE_ID）。

3. 超时后的收场顺序
   冻结 → 查本地意图账本 → 查 S 平面副本 → 按业务键查一次 →
   仍无法判定则 NEEDS_REVIEW 人工复核。
   不自动重发：命令可能已经执行，重发会下两单。

4. 重复的三个来源 / 三道闸
   来源：客户端重试、用户双击、网络或代理重放。
   三道闸：入口闸（在途去重）、发送闸（序号/REF_ID 唯一）、
   结果闸（按业务键合并，而不是再发一条）。

5. 账本为什么先写后发
   若先发后记，进程在「已发送、未记录」窗口崩溃，
   重启后既不知道发过什么，也无法对账，这笔意图永久丢失。

6. 序号为什么要先持久化
   仓库当前是「成功后才 _persist_seq」；超时那条不会被记住，
   重启后可能复用同一个序号。必须先持久化再发送。

7. 状态机的状态与出口
   PENDING_CONFIRM → CONFIRMING → SUBMITTED /
   NEEDS_REVIEW / REJECTED；NEEDS_REVIEW 经对账后
   进入 SUBMITTED 或 REJECTED。

8. 哪三处是 P0
   resync 回调只创建协程未调度；API_SEQ_NUM 水位线可回退；
   订阅侧 route 合并用真值判断，丢掉合法 0。
```

一句话总结：**命令侧的编号只证明"我发过"，不证明"EMSX 做过"；对账与幂等必须由客户端闭环。**

---

## 知识点 1：两层状态——订单与路由

### 时序图 / 流程图 / 逻辑链

```text
订单（ORDER）是聚合根
	│
	├─ 路由 1（ROUTE）：送给 broker A
	├─ 路由 2（ROUTE）：送给 broker B
	└─ 路由 3（ROUTE）：送给 dark pool

订单状态 = 所有路由汇总后的整体状态
路由状态 = 单个子单在单个 broker 处的生命周期

身份关系：
	订单：EMSX_SEQUENCE
	路由：EMSX_SEQUENCE + EMSX_ROUTE_ID
```

```text
一个订单可以同时有多条路由，
所以「订单 WORKING」不等于「每条路由都 WORKING」；
反过来，任一路由 FILLED 也不等于订单 FILLED。
```

### 输入代码

```python
order_status = msg.getElementAsString("EMSX_STATUS")   # 订单级
route_status = route_msg.getElementAsString("EMSX_STATUS")  # 路由级

# 同一个字段名，作用域不同；靠消息所属的订阅/主题区分
```

### 输出结果

```text
订单：EMSX_STATUS = "WORKING"
路由 1：EMSX_STATUS = "WORKING"
路由 2：EMSX_STATUS = "FILLED"
路由 3：EMSX_STATUS = "REJECTED"
```

### 解释（5W1H + 关联）

- **What**：订单与路由是两层聚合，各自有独立的 `EMSX_STATUS`。
- **Why**：一个订单可以拆给多个 broker；整体状态与单条路由状态不是一回事。
- **Who**：EMSX 维护并推送；客户端按业务键分层存储。
- **When**：订单状态随路由汇总变化；路由状态随 broker 回执变化。
- **Where**：`/order` 订阅给订单级，`/route` 订阅给路由级。
- **How**：先按业务键归位，再分别合并；不要用一个状态字段同时表达两层。

**关联**：第 1 轮知识点 5（业务键）；第 2 轮知识点 2（按业务键合并）。

【自测重点】订单状态是汇总值，路由状态是子单值；两层不能混用。

---

## 知识点 2：R 平面驱动的跃迁

### 时序图 / 流程图 / 逻辑链

```text
CreateOrder 受理
	└─▶ 订单出现，EMSX_STATUS = NEW（已 staged，尚未建路由）

RouteOrder / RouteEx 受理
	└─▶ 路由创建并发送，路由 EMSX_STATUS = SENT
	    订单可能随第一条路由从 NEW 进入 SENT

ModifyRouteEx 受理
	└─▶ 路由进入 REPPEN 或 CXLRPRQ（改单请求在途）

CancelOrderEx / CancelRouteEx 受理
	└─▶ 路由进入 CXLREQ（撤单请求在途）
	    订单在 E2E 流程下可能进入 CXL-PEND
```

```text
关键：R 的「受理」只说明请求入队，
不直接等于上面任何一个状态；
状态仍然是 S 平面推回来的观测值。
上图的箭头是「预期会观察到」，不是「命令返回即成立」。
```

### 输入代码

```python
# 命令侧只关心受理/拒绝/未知
response = send_request("RouteEx", {...})
if response.ok:
    # 不要在这里把本地状态写成 WORKING
    mark_route_pending(order_seq, route_ref)
```

### 输出结果

```text
R 受理：ok=True
本地：route_status = PENDING_CONFIRM（客户端自己的状态）
S 推送：EMSX_STATUS = SENT → 再 WORKING
```

### 解释（5W1H + 关联）

- **What**：R 平面能"请求"的跃迁：建单、建路由、改单、撤单。
- **Why**：客户端需要知道"我发起的动作"预期会把状态带到哪里，才能对账。
- **Who**：客户端发命令；EMSX 决定是否受理、何时执行。
- **When**：用户动作时。
- **Where**：请求/响应；本地意图账本。
- **How**：R 只记录"意图已受理"，S 才记录"状态已变化"。

**文档事实**：`CreateOrder` 建订单（`NEW` = staged，无路由）；`RouteOrder` / `RouteEx` 建并发送路由；`ModifyRoute` / `CancelRoute` 产生 `REPPEN` / `CXLRPRQ` / `CXLREQ` 等在途状态。  
**待确认假设**：不同请求（如 `CreateOrderEx`）是否一次创建订单+路由，以具体请求文档为准；本文不把两者混为一谈。

**关联**：第 3 轮知识点 3（受理 ≠ 状态）、知识点 5（账本状态机）。

【自测重点】R 驱动的是"请求"，不是"状态"；状态永远从 S 平面回来。

---

## 知识点 3：S 平面驱动的跃迁

### 时序图 / 流程图 / 逻辑链

```text
订单级（文档跃迁表）：
	NEW ──第一条路由发送──▶ SENT
	SENT ──broker 确认──▶ WORKING
	WORKING ──部分成交──▶ PARTFILL
	WORKING ──全部成交──▶ FILLED
	PARTFILL ──最后一笔成交──▶ FILLED
	WORKING ──全部路由无成交撤销──▶ ASSIGN
```

```text
路由级（文档状态表 + 跃迁表）：
	SENT ──broker 确认──▶ WORKING
	WORKING ──部分成交──▶ PARTFILLED
	WORKING ──100% 单笔成交──▶ FILLED
	PARTFILLED ──继续成交──▶ PARTFILLED（WORKING↓ / FILLED↑）
	PARTFILLED ──最后一笔──▶ FILLED
	SENT / WORKING ──broker 拒绝──▶ REJECTED
	WORKING ──撤单成功──▶ CANCEL
	CXLREQ ──撤单被拒──▶ CXLREJ
	REPPEN / CXLRPRQ ──改单被接受──▶ CXLREP
	REPPEN / CXLRPRQ ──改单被拒──▶ CXLRPRJ
	QUEUED ──到释放时间──▶ SENT
```

```text
无客户端命令也会发生的跃迁：
	交易所收盘 + 8 小时 ──▶ EXPIRED
	broker 标记当日结束 ──▶ DONE
	broker bust ──▶ BUST
	broker 更正成交 ──▶ CORRECTED
	broker 侧错误 ──▶ ROUTE-ERR
```

### 输入代码

```python
def apply_status(row, msg):
    new = msg.getElementAsString("EMSX_STATUS")
    old = row.status
    row.status = new
    audit_transition(row.key, old, new)   # 只记录观测到的跃迁
```

### 输出结果

```text
old=WORKING → new=PARTFILLED  （收到部分成交）
old=PARTFILLED → new=FILLED   （收到最后一笔）
old=CXLREQ → new=CANCEL       （撤单成功）
```

### 解释（5W1H + 关联）

- **What**：S 平面承载绝大多数状态跃迁，包括客户端没发过命令的那些。
- **Why**：状态的所有者是 EMSX / broker / 交易所，不是客户端。
- **Who**：EMSX 推送；客户端只做观测与记录。
- **When**：订阅期间持续发生。
- **Where**：`/order` 与 `/route` 的 `Update(7)` 消息。
- **How**：按业务键合并 `EMSX_STATUS`；用 `API_SEQ_NUM` 排序。

**用户类型差异**（文档事实）：
- `ORD-PEND` / `MOD-PEND` / `CXL-PEND`：仅 Sell-Side EMSX→EMSX（E2E）流程。
- `A-SENT` / `ALLOCATED`：仅 Bloomberg STP 用户。
- `OA-SENT`：仅 Bloomberg AIM 用户。
- `OMS-PEND`：送往买方 OMS 做合规检查。

**关联**：第 2 轮知识点 2（乱序）；知识点 4（Delete 后仍可能继续上报）。

【自测重点】大量跃迁没有对应的客户端命令；状态机必须能接受"不是我触发的"变化。

---

## 知识点 4：观测不到与不能假设的跃迁

### 时序图 / 流程图 / 逻辑链

```text
客户端看到的是「as-at-now」快照，不是事件流：
	t1: WORKING
	t2: FILLED
	中间可能发生过 PARTFILLED，但两条 Update 之间没有它

所以：
	❌ 不能要求「必须见过 SENT 才能接受 WORKING」
	❌ 不能用「状态跳级」判定数据错误
	✅ 只能校验「当前值是否合法」，不能校验「路径是否完整」
```

```text
另一个盲区：Delete(8) ≠ 立刻消失
	文档：已删除/已完成的订单仍会继续上报 24–48 小时；
	收到消息要查 EMSX_STATUS 判断是否还是 live order。
```

### 输入代码

```python
def is_live(status: str) -> bool:
    # 文档口径：删除后仍可能继续上报，需看状态判断是否 live
    return status not in {"FILLED", "EXPIRED", "CANCEL", "CANCELLED", "ASSIGN"}
```

### 输出结果

```text
收到 EVENT_STATUS=8（rolled off blotter）
	但之后仍可能收到该订单的 Update
	→ 以 EMSX_STATUS 判断，而不是以「是否收到过 Delete」判断
```

### 解释（5W1H + 关联）

- **What**：客户端只能观测到状态快照，观测不到完整跃迁路径。
- **Why**：`Update` 只带动态字段的当前值，不带"从哪来"。
- **Who**：EMSX 决定推送节奏；客户端不能反推中间过程。
- **When**：任何时候。
- **Where**：`EMSX_STATUS` 的当前值 vs 本地记录的上一个值。
- **How**：把每次变化记为一条"观测到的跃迁"，但不用它做完整性校验。

**关键结论**：状态机在客户端是**观测模型**，不是**协议保证**。协议只保证"当前值是什么"，不保证"你一定看到每一步"。

**关联**：第 1 轮知识点 4（Update 只带动态字段）；第 2 轮知识点 4（Delete 与墓碑）。

【自测重点】状态可以跳级出现；不能用"没看到 SENT"判定异常。

---

## 知识点 5：枚举不一致与防御性归一化

### 时序图 / 流程图 / 逻辑链

```text
文档自身的三个不一致：
	① 订单值表写 PARTFILLED，跃迁表写 PARTFILL
	② 订单跃迁表出现 SENT，订单值表没有 SENT
	③ 订单跃迁表出现 ASSIGN，订单值表没有 ASSIGN

结论：
	不要把 EMSX_STATUS 当封闭枚举校验；
	按「字符串 → 归一化状态」映射，未知值保留原文并告警。
```

```text
仓库现状（_constants.py STATUS_MAP）：
	PARTFILLED / PARTFILL → PARTIAL
	CXL-PEND / CXLPENDING → PENDING_CANCEL
	EXPIRED → CANCELLED          ← 有损：丢掉了「过期」语义
	CANCEL / CANCELLED → CANCELLED
	ROUTED / ACTIVE → WORKING
	PENDING / PEND-NEW → NEW
```

### 输入代码

```python
STATUS_MAP = {
    "NEW": "NEW", "WORKING": "WORKING",
    "PARTFILLED": "PARTIAL", "PARTFILL": "PARTIAL",
    "FILLED": "FILLED",
    "CXL-PEND": "PENDING_CANCEL",
    "REJECTED": "REJECTED",
    "EXPIRED": "CANCELLED",
    "ASSIGN": "ASSIGN",
}

def normalize(raw: str) -> str:
    return STATUS_MAP.get(raw.upper(), raw.upper())   # 未知值原样保留
```

### 输出结果

```text
"PARTFILL"   → "PARTIAL"
"PARTFILLED" → "PARTIAL"
"ASSIGN"     → "ASSIGN"
"FOO-BAR"    → "FOO-BAR"（保留原文，记录告警）
```

### 解释（5W1H + 关联）

- **What**：文档枚举不自洽，仓库映射也有有损项。
- **Why**：若把状态当封闭枚举，遇到未列出的合法值会丢单或报错。
- **Who**：客户端负责归一化与告警。
- **When**：每次读 `EMSX_STATUS` 时。
- **Where**：适配层（`STATUS_MAP` 一类的位置）。
- **How**：映射 + 未知值透传 + 告警；有损映射要显式记录。

**有损映射的风险**：`EXPIRED → CANCELLED` 会让"到期"和"撤销"在业务层不可区分；若报表或风控需要区分，必须保留原始 `EMSX_STATUS`，不能只存归一化值。

**关联**：第 2 轮知识点 4（墓碑判定也依赖状态）；知识点 6（状态用于门禁）。

【自测重点】状态不是封闭枚举；未知值要保留原文，有损映射要显式记录。

---

## 知识点 6：状态机该做什么、不该做什么

### 时序图 / 流程图 / 逻辑链

```text
该做：
	① UI 展示（当前状态 + 最近一次变化）
	② 业务门禁（能不能撤、能不能改）
	③ 对账（把本地意图账本与 S 平面状态对上）
	④ 异常识别（长期停在在途状态、ROUTE-ERR）

不该做：
	❌ 排序（用 API_SEQ_NUM，不用状态先后）
	❌ 去重（用 API_SEQ_NUM，不用状态）
	❌ 身份识别（用业务键，不用状态）
	❌ 完整性校验（不能要求状态路径连续）
```

```text
门禁矩阵（业务策略，非 EMSX 保证）：
	订单 NEW / WORKING / PARTFILLED   → 可撤、可改
	订单 FILLED / EXPIRED / ASSIGN    → 不可撤、不可改
	路由 SENT / WORKING / PARTFILLED  → 可撤
	路由 QUEUED / HOLD                → 可撤（以 broker 支持为准）
	路由 CXLREQ                       → 撤单在途，不重复发
	路由终态（FILLED/CANCEL/REJECTED/DONE/BUST）→ 不可撤
```

### 输入代码

```python
CANCELLABLE_ORDER = {"NEW", "WORKING", "PARTFILLED"}
CANCELLABLE_ROUTE = {"SENT", "WORKING", "PARTFILLED", "QUEUED", "HOLD"}

def can_cancel_order(status: str) -> bool:
    return normalize(status) in CANCELLABLE_ORDER
```

### 输出结果

```text
can_cancel_order("WORKING")    → True
can_cancel_order("FILLED")     → False
can_cancel_order("PARTFILL")   → True（归一化后）
```

### 解释（5W1H + 关联）

- **What**：状态机的用途是展示、门禁、对账、异常识别。
- **Why**：把状态当排序/去重/身份键，会与日志号、业务键的职责冲突。
- **Who**：业务层与 UI；协议层只提供观测值。
- **When**：每次状态变化后重算可用动作。
- **Where**：业务规则层，不在协议适配层。
- **How**：用归一化状态驱动门禁；门禁规则要标注为业务策略，随 broker/流程变化。

**注意**：门禁矩阵是仓库/业务约定，不是 EMSX 文档承诺。撤单最终是否被接受，仍由 broker 返回 `CANCEL` / `CXLREJ` 决定。

**关联**：知识点 2/3（R/S 驱动）、第 3 轮知识点 3（对账）。

【自测重点】状态用于展示与门禁，不用于排序、去重、身份识别。

---

## 自测重点卡片

```text
① 订单是聚合根，路由是子单；两层状态不能混用。
② R 只驱动「请求」；状态永远从 S 平面回来。
③ 大量跃迁没有客户端命令：broker、交易所、合规都会改状态。
④ 客户端只看到 as-at-now 快照，状态可以跳级；不能校验路径连续。
⑤ Delete(8) ≠ 立即消失；已删订单仍可能上报 24–48h，看 EMSX_STATUS。
⑥ 文档枚举不自洽：PARTFILL/PARTFILLED、SENT/ASSIGN 出现在跃迁表但不在值表。
⑦ 状态归一化：映射 + 未知值透传 + 告警；有损映射（EXPIRED→CANCELLED）要显式记录。
⑧ 状态机用于展示/门禁/对账/异常识别，不用于排序/去重/身份。
```

---

## 本轮自测

1. 订单状态与路由状态是什么关系？为什么不能用一个状态字段表达两层？
2. 哪些跃迁由 R 平面驱动？R 的「受理」为什么不等于状态？
3. 哪些跃迁没有对应的客户端命令？举三个例子。
4. 为什么不能要求"必须看到 SENT 才能看到 WORKING"？
5. `Delete(8)` 之后为什么还可能收到该订单的消息？应该看什么判断是否 live？
6. 文档里订单状态枚举有哪三个不自洽之处？
7. 为什么 `EXPIRED → CANCELLED` 是有损映射？应该怎么补救？
8. 状态机适合做什么、不适合做什么？各举两例。

> 本轮只问这一次。答不出或答错，下一轮开头会详细解答，然后进入第 5 轮（端到端时序：从点击下单到看板更新，逐步标注两条通道的交汇点）。

---

# 重启版第 5 轮：端到端时序——从点击下单到看板更新

## 本轮清单

1. 从点击到看板出现，完整时间轴上每一步发生了什么？
2. R 与 S 在哪些点交汇？哪些点会断？
3. 为什么“响应先到、订阅后到”是常态？反过来先到又意味着什么？
4. 订阅还没 EOI 时下单，会发生什么？
5. 撤单的端到端时序与下单有什么不同？
6. 哪些时间窗口必须由客户端兜住？

---

## 上一轮自测总结+解释

本轮没收到作答，按约定直接给标准答案；不重复考，讲完即进入第 5 轮。

```text
1. 订单状态与路由状态的关系
   订单是聚合根，路由是子单；订单状态是所有路由汇总后的整体值，
   路由状态是单条子单在单个 broker 处的生命周期。
   一个订单可有多条路由，所以一个状态字段无法同时表达两层。

2. R 驱动哪些跃迁 / 受理为什么不等于状态
   R 驱动：建单、建路由、改单、撤单。
   受理只说明请求入队或被接受，EMSX 何时执行、是否执行成功，
   只能由 S 平面的 EMSX_STATUS 证明。

3. 没有客户端命令的跃迁（举例）
   EXPIRED（收盘 + 8h）、DONE（broker 当日结束）、BUST、
   CORRECTED、ROUTE-ERR、broker 侧 REJECTED、QUEUED 到期释放。

4. 为什么不能要求「见过 SENT 才接受 WORKING」
   Update 是 as-at-now 快照，不带路径；中间状态可能在两条消息之间
   发生而客户端没看到。状态可以跳级，不能拿路径完整性做校验。

5. Delete(8) 之后为什么还可能收到消息
   Delete 表示滚出 blotter；文档说明已删除/已完成的订单仍会继续
   上报 24–48 小时。判断是否 live 要看 EMSX_STATUS，而不是看过没看过 Delete。

6. 文档订单枚举的三个不自洽
   ① 值表写 PARTFILLED，跃迁表写 PARTFILL；
   ② 跃迁表出现 SENT，值表没有 SENT；
   ③ 跃迁表出现 ASSIGN，值表没有 ASSIGN。

7. EXPIRED → CANCELLED 为什么有损 / 怎么补救
   它把「到期」和「撤销」合并成一类，业务层无法区分。
   补救：保留原始 EMSX_STATUS，或把 EXPIRED 作为独立归一化状态。

8. 状态机该做什么 / 不该做什么
   该做：UI 展示、业务门禁、对账、异常识别。
   不该做：排序（用 API_SEQ_NUM）、去重（用 API_SEQ_NUM）、
   身份识别（用业务键）、路径完整性校验。
```

一句话总结：**状态是观测值，不是路径记录；端到端可靠性靠客户端把断点一个个兜住。**

---

## 知识点 1：下单的正常路径

### 时序图 / 流程图 / 逻辑链

```text
时间轴（两条通道并行）：

t0         t1          t2           t3              t4            t5
│          │           │            │               │             │
点击        写账本       持久化 seq    sendRequest      RESPONSE      S: NEW / SENT
           PENDING     EMSX_REQ     correlationId    ACCEPTED
                                                      │
                                                      └── 业务键 ──┐
                                                         EMSX_SEQUENCE
                                                                     ▼
                                                              S: WORKING → PARTFILLED → FILLED
```

```text
每一步的归属：
	t0  用户 / UI
	t1  客户端账本（先写后发）
	t2  客户端持久化（先持久化再发）
	t3  R 平面
	t4  R 平面回执
	t5  S 平面推送
```

### 输入代码

```python
def submit_order(intent):
    ledger.insert(intent, status="PENDING_CONFIRM")   # ① 先落盘
    seq = next_request_seq()
    persist_seq(seq)                                   # ② 先持久化
    try:
        resp = send("CreateOrder", intent, seq)
    except Timeout:
        ledger.update(intent, "NEEDS_REVIEW")          # ③ 未知，不重发
        return
    ledger.update(intent, "SUBMITTED", order_seq=resp.EMSX_SEQUENCE)
    await wait_for_subscription(order_seq=resp.EMSX_SEQUENCE, timeout=...)
```

### 输出结果

```text
ledger: PENDING_CONFIRM → SUBMITTED（order_seq=4116181）
S 平面：NEW → SENT → WORKING → PARTFILLED → FILLED
```

### 解释（5W1H + 关联）

- **What**：一次下单横跨客户端、R 平面、S 平面三段。
- **Why**：每段的失败模式不同，必须分开处理。
- **Who**：客户端负责账本与对账；EMSX 负责受理与状态。
- **When**：用户点击到订单终态。
- **Where**：账本、R 响应、S 推送。
- **How**：先写后发、先持久化再发、用业务键把两平面接起来。

**关联**：第 3 轮知识点 5（账本）、第 4 轮知识点 2（R 受理 ≠ 状态）。

【自测重点】时间轴上客户端只负责 t1–t3 与对账；t4 之后不能替 EMSX 写状态。

---

## 知识点 2：R 与 S 的到达顺序

### 时序图 / 流程图 / 逻辑链

```text
常态：R 回执先到，S 推送后到
	因为 R 是点对点响应，S 是另一条通道的持续流。

也可能：S 先到，R 回执后到
	两条通道独立，文档没有保证先后。
	此时客户端先看到一行订单，但还不知道「是不是自己下的」。
```

```text
S 先到时的三种判断：
	① 行里带 REF_ID，且账本里有对应意图 → 直接绑定
	② 行里没有 REF_ID，但 EMSX_SEQUENCE 已在账本 → 按业务键绑定
	③ 都没有 → 放进 orphan 缓冲，等 R 回执到达后再匹配
```

### 输入代码

```python
def on_subscription_new(row):
    if row.ref_id and (intent := ledger.by_ref(row.ref_id)):
        bind(intent, row)
    elif (intent := ledger.by_order_seq(row.EMSX_SEQUENCE)):
        bind(intent, row)
    else:
        orphan_buffer.add(row)      # 可能是别处下的单，也可能是自己的回执未到
```

### 输出结果

```text
R 先到：SUBMITTED(order_seq=4116181) → S 到达 → 直接绑定
S 先到：orphan(4116181) → R 到达 → 按业务键绑定 → orphan 移除
```

### 解释（5W1H + 关联）

- **What**：两条通道的到达顺序不确定。
- **Why**：R 与 S 是独立机制，不能假设“先有回执再有推送”。
- **Who**：客户端负责缓冲与绑定。
- **When**：下单后到订单首次出现在看板之间。
- **Where**：账本、orphan 缓冲、订阅缓存。
- **How**：REF_ID 优先，业务键兜底，都没有就暂存。

**不要做的事**：把 orphan 直接当成“别人下的单”丢弃，或直接当成“自己下的单”绑定。两种都会造成对账错误。

**待确认假设**：`EMSX_ORDER_REF_ID` 是否在所有流程中都原样回传到订阅侧，文档没有保证；因此业务键兜底是必需的。

**关联**：第 3 轮知识点 2（两个 REF_ID）、第 2 轮知识点 2（乱序）。

【自测重点】R 与 S 的先后不确定；S 先到时先缓冲，不要急着归属。

---

## 知识点 3：订阅未就绪时下单

### 时序图 / 流程图 / 逻辑链

```text
订阅状态：
	CONNECTING → INIT_PAINT(4)… → EOI(11) → READY

在 READY 之前下单：
	① 本地副本不完整 → 重复校验、敞口校验、可用性校验都不可靠
	② 下单后 S 推送可能落在 INIT_PAINT 里，也可能落在 EOI 后
	③ 无法确认订单是否已出现在看板
```

```text
两种策略（业务选择）：
	A. 硬门禁：ready=False 时拒绝下单（返回 503 / 明确提示）
	B. 软门禁：允许下单，但标记「未校验」，强制人工确认
	无论哪种，都不能假装副本已就绪。
```

### 输入代码

```python
def pre_submit_checks(intent, replica):
    if not replica.ready:
        raise ServiceUnavailable("subscription not ready: EOI pending")
    if replica.has_inflight(intent.key):
        raise DuplicateIntent(intent.key)
```

### 输出结果

```text
ready=False → 503 ServiceUnavailable（硬门禁）
ready=True  → 继续重复/敞口/可用性校验
```

### 解释（5W1H + 关联）

- **What**：订阅未完成 EOI 时，本地副本不能作为下单依据。
- **Why**：半份副本的“没有重复”“敞口够”都可能是假阴性/假阳性。
- **Who**：客户端门禁层。
- **When**：每次提交前。
- **Where**：提交入口。
- **How**：硬门禁或软门禁 + 显式标记；不能静默放行。

**文档事实**：EOI 表示“客户端已处理完所有当前数据，本地存储与 EMSX blotter 一致”。在此之前不成立。

**关联**：第 2 轮知识点 5（INIT_PAINT 竞争）、知识点 6（重连门禁）。

【自测重点】EOI 之前副本不可信；下单门禁必须显式检查 ready。

---

## 知识点 4：撤单的端到端时序

### 时序图 / 流程图 / 逻辑链

```text
t0         t1            t2                t3              t4
│          │             │                 │               │
点击撤单    账本撤销意图    CancelOrderEx     ACCEPTED        S: CXLREQ
                          / CancelRouteEx                    │
                                                            ├─ broker 接受 → S: CANCEL
                                                            └─ broker 拒绝 → S: CXLREJ
```

```text
与下单的关键差异：
	① 撤单多一个「在途」状态 CXLREQ
	② 撤单可能失败（CXLREJ），失败后订单仍在工作
	③ 撤单响应成功 ≠ 已撤；必须等 S 的 CANCEL
	④ CXLREQ 期间不能重复发撤单
```

### 输入代码

```python
def cancel_order(order_seq):
    if not can_cancel_order(cache.status(order_seq)):
        raise InvalidState(order_seq)

    ledger.insert_cancel(order_seq)                 # 先落盘
    resp = send("CancelOrderEx", {"EMSX_SEQUENCE": order_seq})
    # 不在响应后写 CANCEL；等 S 推 CXLREQ → CANCEL / CXLREJ
    return resp
```

### 输出结果

```text
R：ACCEPTED
S：CXLREQ（在途）→ CANCEL（成功）或 CXLREJ（失败）
```

### 解释（5W1H + 关联）

- **What**：撤单是“请求”，不是“结果”；中间有在途状态。
- **Why**：broker 可能拒绝撤单；把受理当成功会导致本地状态与 EMSX 不一致。
- **Who**：客户端发请求；broker 决定是否撤销。
- **When**：用户撤单动作到 S 推终态。
- **Where**：R 响应 + S 的 `CXLREQ` / `CANCEL` / `CXLREJ`。
- **How**：响应只推进账本到“在途”；终态以 S 为准。

**CXLREQ 期间的纪律**：把它当作“已锁定”，不重复发撤单；收到 `CXLREJ` 后再按业务策略决定是否重试。重复发可能触发 broker 侧重复处理。

**关联**：第 4 轮知识点 3（S 驱动跃迁）、知识点 6（门禁矩阵）。

【自测重点】撤单响应成功 ≠ 已撤；`CXLREQ` 是在途，终态看 `CANCEL` / `CXLREJ`。

---

## 知识点 5：断点清单

### 时序图 / 流程图 / 逻辑链

```text
R 侧断点：
	① 客户端 Event.TIMEOUT → UNKNOWN
	② 响应丢失 / 只收到 PARTIAL_RESPONSE
	③ 服务端明确 TIMEOUT → 未执行

S 侧断点：
	④ INIT_PAINT 未完成（EOI 未到）
	⑤ 缺号 → degraded
	⑥ 断线重连 → 新 session

交汇断点：
	⑦ S 先到、R 未到 → orphan
	⑧ REF_ID 未回传 → 只能靠业务键
	⑨ 订单在订阅建立前创建 → 会出现在 INIT_PAINT（不是 New）
	⑩ 订单在 EOI 后创建 → 以 New(6) 到达
```

```text
每个断点都必须有明确的客户端动作，
否则就会出现「本地有、EMSX 没有」或「EMSX 有、本地没有」。
```

### 输入代码

```python
BREAKPOINTS = {
    "R_TIMEOUT": "ledger → NEEDS_REVIEW；对账，不重发",
    "S_NOT_READY": "门禁拒绝或标记未校验",
    "S_GAP": "degraded + resync",
    "S_RECONNECT": "ready=False, last_seq=0, 等 EOI",
    "ORPHAN": "缓冲，等 R 回执按业务键绑定",
}
```

### 输出结果

```text
命中哪个断点 → 执行对应动作 → 账本记录状态 → 不静默吞掉
```

### 解释（5W1H + 关联）

- **What**：端到端路径上有十个已知断点。
- **Why**：每条断点都可能造成两平面不一致。
- **Who**：客户端负责兜住。
- **When**：下单、撤单、订阅、重连全流程。
- **Where**：账本、门禁、缓冲、resync。
- **How**：一断点一动作，且动作可审计。

**关联**：第 2 轮全部冲突处理；第 3 轮知识点 3（UNKNOWN）。

【自测重点】断点不是异常，是设计的一部分；每个断点都要有确定动作。

---

## 知识点 6：客户端必须兜住的时间窗口

### 时序图 / 流程图 / 逻辑链

```text
窗口 ①：已发送、未确认
	账本 = PENDING_CONFIRM / CONFIRMING
	动作：等回执；超时 → NEEDS_REVIEW

窗口 ②：已确认、未推送
	账本 = SUBMITTED，S 尚未出现该订单
	动作：按业务键等待；超过阈值 → 查询对账

窗口 ③：已推送、未关联
	orphan 缓冲非空
	动作：REF_ID / 业务键匹配；匹配不上则保留待查

窗口 ④：撤单在途
	S = CXLREQ
	动作：锁定，不重复发；等 CANCEL / CXLREJ

窗口 ⑤：断线重连
	ready=False
	动作：重置水位、等 EOI、期间不对外承诺状态

窗口 ⑥：Delete 之后
	行已滚出 blotter，但仍可能上报
	动作：继续接收，按 EMSX_STATUS 判断 live
```

### 输入代码

```python
WINDOW_ACTIONS = {
    "SENT_NOT_CONFIRMED": "wait_or_mark_unknown",
    "CONFIRMED_NOT_PUSHED": "wait_then_query_by_business_key",
    "PUSHED_NOT_BOUND": "match_ref_or_buffer_orphan",
    "CANCEL_IN_FLIGHT": "lock_no_resend",
    "RECONNECTING": "reset_and_wait_eoi",
    "DELETED_BUT_REPORTING": "keep_receiving_check_status",
}
```

### 输出结果

```text
每个窗口都有对应动作；没有「什么都不做」的窗口。
```

### 解释（5W1H + 关联）

- **What**：六个时间窗口是两端状态不一致的高发区。
- **Why**：R 与 S 独立，任何窗口都可能出现“一边有一边没有”。
- **Who**：客户端兜底。
- **When**：从提交到终态的整个生命周期。
- **Where**：账本状态机 + 订阅缓存 + 对账任务。
- **How**：窗口 → 动作 → 审计，形成闭环。

**关联**：知识点 1–4；第 3 轮知识点 5（账本状态机）。

【自测重点】六个窗口都要有动作；最危险的是“已确认未推送”和“撤单在途”。

---

## 自测重点卡片

```text
① 下单时间轴：点击 → 写账本 → 持久化 seq → sendRequest → RESPONSE → S 推送。
② R 与 S 到达顺序不确定；S 先到要缓冲，不能急着归属。
③ EOI 之前副本不可信；下单门禁必须检查 ready。
④ 撤单响应成功 ≠ 已撤；CXLREQ 在途，终态看 CANCEL / CXLREJ。
⑤ 十个断点：R 超时/丢响应、S 未就绪/缺号/重连、orphan/REF_ID 缺失/建单时点。
⑥ 六个时间窗口都要有确定动作，不能有「什么都不做」的窗口。
```

---

## 本轮自测

1. 从点击到看板更新，时间轴上客户端负责哪几步？EMSX 负责哪几步？
2. 为什么“响应先到、订阅后到”是常态？S 先到时应该怎么处理？
3. 订阅还没 EOI 时下单，会破坏哪些校验？应该怎么门禁？
4. 撤单的端到端时序与下单有什么三点关键差异？
5. `CXLREQ` 期间为什么不能重复发撤单？失败后应该看什么？
6. 端到端路径上有哪些断点？至少说出六个。
7. “已确认、未推送”窗口应该做什么？超过阈值后呢？
8. `Delete(8)` 之后为什么还要继续接收该订单的消息？

> 本轮只问这一次。答不出或答错，下一轮开头会详细解答，然后进入第 6 轮（生产级缺口清单：按风险排序，区分 P0/P1，并给出可验证的验收方式）。

---

# 重启版第 6 轮：生产级缺口清单（按风险排序）

## 本轮清单

1. P0 / P1 / P2 的分级标准是什么？
2. 当前有哪三处 P0？各自的触发路径、后果、验收方式是什么？
3. 有哪五处 P1？哪些已经被修掉、哪些说法已经过时？
4. 每个缺口怎么用测试或故障注入验证？
5. 为什么"测试绿灯"不等于"生产路径没问题"？
6. 缺口怎么落成可交付的任务卡？

---

## 上一轮自测总结+解释

本轮没收到作答，按约定直接给标准答案；不重复考，讲完即进入第 6 轮。

```text
1. 客户端负责哪几步 / EMSX 负责哪几步
   客户端：点击 → 写账本 → 持久化 seq → sendRequest → 对账。
   EMSX：受理回执（R）→ 状态推送（S）。
   客户端不能替 EMSX 写状态（WORKING/FILLED 只能来自 S）。

2. 为什么 R 先到是常态 / S 先到怎么办
   R 是点对点响应，S 是独立通道的持续流，所以 R 通常先到；
   两条通道独立，S 先到也可能。S 先到时：
   REF_ID 匹配 → 业务键匹配 → 都不行就进 orphan 缓冲，等 R 回执。

3. EOI 前下单破坏哪些校验 / 怎么门禁
   破坏重复校验、敞口校验、可用性校验（副本不完整）。
   门禁：ready=False 时硬拒绝（503）或软门禁 + 显式「未校验」标记。

4. 撤单与下单的三点关键差异
   ① 多一个在途状态 CXLREQ；
   ② 撤单可能失败（CXLREJ），订单仍在工作；
   ③ 响应成功 ≠ 已撤，终态看 S 的 CANCEL。

5. CXLREQ 期间为什么不能重复发 / 失败后看什么
   重复发可能触发 broker 重复处理；收到 CXLREJ 后
   先看订单/路由当前状态，再按业务策略决定是否重试。

6. 端到端断点（至少六个）
   R 超时、响应丢失/只收到 PARTIAL、服务端 TIMEOUT、
   EOI 未完成、缺号、重连、S 先到 R 未到、REF_ID 未回传、
   建单早于订阅（落在 INIT_PAINT）、建单晚于 EOI（New）。

7. 「已确认、未推送」窗口做什么
   按业务键等待 S 出现；超过阈值后走查询对账；
   不重发命令。

8. Delete(8) 之后为什么还要继续接收
   Delete 只表示滚出 blotter；文档说明已删除/已完成订单
   仍可能继续上报 24–48 小时，是否 live 要看 EMSX_STATUS。
```

一句话总结：**端到端的正确性不取决于某一步做对，而取决于每个断点都有兜底。**

---

## 知识点 1：分级标准

### 时序图 / 流程图 / 逻辑链

```text
P0：会让交易决策基于错误状态，或有明确重复下单/资损路径，
    且当前没有兜底。
	判定问题：如果它发生，客户会不会下错单、撤错单、看不到真实敞口？

P1：会造成状态不一致或运维盲区，但有告警/人工兜底，
    或触发条件较窄。
	判定问题：如果它发生，是否能在当天发现并修正？

P2：体验、可观测性、维护性问题，不影响正确性。
	判定问题：如果它永远不修，业务是否仍能正确运行？
```

```text
分级不看「代码丑不丑」，只看：
	触发概率 × 后果严重度 × 现有兜底
```

### 输入代码

```python
SEVERITY = {
    "wrong_state_used_for_trading": "P0",
    "duplicate_order_path":          "P0",
    "stale_display_only":            "P1",
    "missing_metric":                "P2",
}
```

### 输出结果

```text
resync 不执行 → 交易前校验读到旧副本 → P0
水位回退 → 误判缺号/漏判缺号 → P0
WORKING=0 被丢弃 → 已停路由仍显示在工作 → P0
序号超时未持久化 → 重启后复用 → P1（有审计可发现）
```

### 解释（5W1H + 关联）

- **What**：三级分类，依据是后果与兜底，不是代码风格。
- **Why**：资源有限，必须先修会让客户做错决策的。
- **Who**：维护者与评审者。
- **When**：每轮交付前重排一次。
- **Where**：任务卡、PR 描述、风险登记。
- **How**：触发概率 × 后果 × 兜底。

**关联**：第 5 轮知识点 6（时间窗口）；本轮知识点 2–3。

【自测重点】P0 的判据是"客户会不会因此下错单/看不到真实敞口"，不是"代码是否优雅"。

---

## 知识点 2：三处 P0

### 时序图 / 流程图 / 逻辑链

```text
P0-1 resync 回调未被 await
	gap 检测 → _schedule_resync(stream)
	         → cb(stream)                    ← 同步调用
	         → 生产注册的是 lambda: refresh_subscription()
	         → refresh_subscription 是 async def
	         → 返回 coroutine，没人 await
	         → 重同步从未发生

P0-2 API_SEQ_NUM 水位可回退
	last=5 → 迟到事件 seq=3 → setattr(attr, 3)
	→ 水位变 3 → 下一条 6 被误判为「跳号」或漏判

P0-3 route UPDATE 丢掉合法 0
	cached WORKING=100，来了一条 WORKING=0
	→ 合并条件 new_val != 0 不成立
	→ 回填 cached 100 → 路由永远显示在工作
```

### 输入代码

```python
# P0-1（subscriptions.py:952-964）
def _schedule_resync(self, stream):
    for cb in self._resync_callbacks:
        cb(stream)          # 若 cb 返回 coroutine，这里直接丢弃

# P0-2（subscriptions.py:925-940）
if last_seen and detect_seq_gap(last_seen, api_seq_num):
    self._schedule_resync(stream)
setattr(self, attr, api_seq_num)   # 无条件写入，允许回退

# P0-3（subscriptions.py:468-491）
if new_val is not None and new_val != "" and new_val != 0:
    update_dict[field_name] = new_val
elif cached_val is not None and cached_val != "" and cached_val != 0:
    update_dict[field_name] = cached_val
```

### 输出结果

```text
P0-1：日志写「scheduling cache resync」，实际 refresh 调用次数 = 0
P0-2：last=5，收到 3 → last=3；再收到 6 → 被判定 gap
P0-3：WORKING 100 → 收到 0 → 本地仍为 100
```

### 解释（5W1H + 关联）

- **What**：三处会让副本与 EMSX 不一致，且不一致会被交易前校验使用。
- **Why**：它们都在"异常路径"上，正常行情下不显形。
- **Who**：订阅引擎与调度层。
- **When**：缺号、迟到事件、路由结束时。
- **Where**：`subscriptions.py`、`main.py` 的回调注册、`adapter.py` 的 refresh。
- **How**：await/调度 coroutine；水位取 max；合并按"字段是否存在"判断，不按真值。

**关键细节**：P0-1 的测试用的是同步回调 `calls.append`，所以测试绿灯；生产注册的是 async 方法，返回 coroutine。**测试形态与生产形态不一致，是这类缺口最容易被漏掉的原因。**

**关联**：第 2 轮知识点 2/3/6；第 5 轮知识点 6（窗口 ⑤）。

【自测重点】P0-1 是"日志说做了、实际没做"；P0-3 是"0 是合法值，不是空值"。

---

## 知识点 3：五处 P1 与三处已修复

### 时序图 / 流程图 / 逻辑链

```text
P1-1 序号持久化在成功后（request_handler.py:507-508）
	超时/异常不持久化 → 重启后可能复用同一序号

P1-2 直接 route 端点 504 不冻结（orders_crud.py:184-187）
	audit unknown 后直接 raise；没有把账本置 NEEDS_REVIEW
	（提交流程 submission_service 才有冻结）

P1-3 Delete 无墓碑 + UPDATE 缺失即插入（subscriptions.py:497-504）
	删除后迟到的 Update 会把行重新插回来

P1-4 INIT_PAINT 提前置真（adapter.py:231-237）
	缓存里只要有任意订单就置 init_paint_done=True
	→ 启动即宣称 ready，实际 blotter 不完整

P1-5 无按 seq 去重
	增量处理不比较已应用水位；重复事件会重复合并/广播
```

```text
已修复 / 已过时的说法（不要再引用）：
	✅ 非 504 HTTPException 未回写 persist_result
	   → submission_service.py:194-197 已回写 PENDING_CONFIRM
	✅ 504 → NEEDS_REVIEW 未实现
	   → submission_service.py:174-186 已实现并写 audit unknown
	✅ resync 回调完全没接线
	   → main.py:319-320 已注册；问题变成「注册了但没 await」
```

### 输入代码

```python
# P1-2（orders_crud.py:184-187）
except HTTPException as exc:
    audit_result(correlation_id, "unknown" if exc.status_code == 504 else "fail")
    raise                     # 没有冻结动作
```

### 输出结果

```text
P1-1：发送 seq=7 超时 → 未持久化 → 重启恢复 6 → 下一条又是 7
P1-2：504 返回调用方 → 调用方重试 → 可能第二条订单
P1-3：Delete(4116181) → Update(4116181) → 行被重新插入
P1-4：INIT_PAINT 只来 1 条 → get_startup_status 已报 ready
P1-5：同一 seq 投两次 → 广播/回调触发两次
```

### 解释（5W1H + 关联）

- **What**：五处 P1 与三处已修复项。
- **Why**：P1 有可见征兆或人工兜底，但仍应在下一批修掉。
- **Who**：后端与调度层。
- **When**：超时、重启、删除、启动、重复投递时。
- **Where**：请求层、路由层、订阅层、启动状态。
- **How**：先持久化、统一提交流程、墓碑、EOI 门禁、seq 去重。

**重要**：上面三条「已修复」是代码事实，来自当前分支的静态阅读；若要对外引用，仍应以测试或运行验证为准。**不要把旧结论当现状。**

**关联**：第 3 轮知识点 5/6；第 2 轮知识点 4/5。

【自测重点】缺口清单会过期；每次引用前先看代码当前位置。

---

## 知识点 4：验收方式

### 时序图 / 流程图 / 逻辑链

```text
每类缺口对应一种可验证手段：
	调度类（P0-1）   → async 回调 + 断言被 await
	单调类（P0-2）   → 投递乱序 seq，断言水位不回退
	合并类（P0-3）   → 构造 cached 非零、incoming 零
	持久化类（P1-1） → 注入异常，断言写库发生
	门禁类（P1-2）   → 断言 504 后状态为 NEEDS_REVIEW
	删除类（P1-3）   → 删除后投同键 Update，断言不复活
	启动类（P1-4）   → 只投 INIT_PAINT，断言未 ready
	去重类（P1-5）   → 同 seq 投两次，断言副作用一次
```

```text
验收必须包含「反向断言」：
	不只断言「做了」，还要断言「没有多做」。
	例：resync 只调用一次；重复事件不触发第二次广播。
```

### 输入代码

```python
@pytest.mark.asyncio
async def test_resync_awaits_async_callback():
    engine = _engine()
    engine._last_order_api_seq_num = 3
    called = []

    async def cb(stream):
        called.append(stream)

    engine.register_resync_callback(cb)
    engine._msg_safe_int = lambda msg, name, default=0: 5
    engine._track_api_seq_num(object(), "order")

    await asyncio.sleep(0)          # 给调度一个 tick
    assert called == ["order"]      # 当前实现会失败
```

### 输出结果

```text
修复前：called == []（coroutine 被丢弃）
修复后：called == ["order"]
```

### 解释（5W1H + 关联）

- **What**：每类缺口的最小可验证测试。
- **Why**：没有验收的修复只是"看起来改了"。
- **Who**：提交者写测试；评审者看反向断言。
- **When**：修复 PR 内。
- **Where**：`backend/api/tests/`。
- **How**：故障注入 + 正反断言 + 重启/重复投递场景。

**注意**：现有 `test_request_dedup_resync.py` 用的是同步回调，覆盖不到生产路径；补测试时要按生产注册形态写。

**关联**：知识点 2/3；`docs/spec/quality-gate.md`。

【自测重点】验收要按生产形态写测试，不能只测"同形状的替身"。

---

## 知识点 5：为什么测试绿灯不等于生产正确

### 时序图 / 流程图 / 逻辑链

```text
测试替身与生产实现的差异点：
	① 回调形态：同步函数 vs async 方法
	② 消息形态：真实 blpapi Element vs 简化 dict/对象
	③ 线程/事件循环：测试单线程 vs 订阅线程 + 主 loop
	④ 时序：测试顺序执行 vs 真实并发到达
	⑤ 生命周期：测试不重启 vs 生产启停/重连

任一差异都可能让测试覆盖不到真实路径。
```

```text
对策：
	替身尽量保形（async 就写 async，Element 就模拟 hasElement）
	关键路径加集成测试（真 SQLite / 真回调注册）
	运行时加指标：gap_count、resync_count、degraded_seconds
```

### 输入代码

```python
# 反例：测试用同步替身，掩盖了 async 生产回调
engine.register_resync_callback(calls.append)

# 正例：按生产形态注册
engine.register_resync_callback(service.refresh_subscription)  # async
```

### 输出结果

```text
反例：测试通过，生产不执行
正例：测试与生产同形，失败即暴露
```

### 解释（5W1H + 关联）

- **What**：测试与生产的形态差异会制造盲区。
- **Why**：单测验证的是"逻辑"，不是"接线"。
- **Who**：测试作者与评审者。
- **When**：写/改测试时。
- **Where**：测试替身、集成测试、运行时指标。
- **How**：保形替身 + 集成测试 + 指标告警。

**关联**：知识点 2（P0-1 正是这个模式）；知识点 4（验收）。

【自测重点】测试替身必须与生产同形；否则绿灯只证明替身没问题。

---

## 知识点 6：从缺口到任务卡

### 时序图 / 流程图 / 逻辑链

```text
一张合格的任务卡：
	标题：[P0] resync 回调未 await
	现象：gap 后日志显示已调度，实际 refresh 未执行
	证据：subscriptions.py:952-964；main.py:319-320
	触发：API_SEQ_NUM 跳号
	后果：缓存陈旧，交易前校验基于旧副本
	修复：调度 coroutine（create_task / 主 loop 调度）
	验收：async 回调测试 + 反向断言只调用一次
	回滚：仅改调度层，无 schema 变更
```

```text
任务卡禁止：
	❌ 「优化一下 resync」——不可验收
	❌ 「可能有问题」——没有触发路径
	❌ 把多个 P0 塞进一张卡——无法独立回滚
```

### 输入代码

```python
TASK_TEMPLATE = {
    "title": "[P?] <一句话现象>",
    "evidence": "file:line",
    "trigger": "<什么条件下发生>",
    "impact": "<对交易/状态的影响>",
    "fix": "<最小改动>",
    "acceptance": "<可执行的断言>",
    "rollback": "<回滚方式>",
}
```

### 输出结果

```text
每张卡都能被第三个人独立复现、修复、验收。
```

### 解释（5W1H + 关联）

- **What**：缺口落成任务卡的固定字段。
- **Why**：没有触发路径与验收标准的任务无法排期与关闭。
- **Who**：发现者写卡；维护者排期。
- **When**：每轮缺口盘点后。
- **Where**：`specs/` 或 issue。
- **How**：一卡一缺口，证据到行，验收可执行。

**关联**：知识点 2–4；`docs/spec/plan-design-principles.md`。

【自测重点】任务卡必须包含触发路径与可执行验收；否则只是感想。

---

## 自测重点卡片

```text
① P0 判据：客户会不会因此下错单/撤错单/看不到真实敞口。
② P0-1：resync 回调返回 coroutine 但未 await；日志说做了，实际没做。
③ P0-2：API_SEQ_NUM 水位无条件写入，迟到事件会让水位回退。
④ P0-3：route 合并用真值判断，WORKING=0 / remainBalance=0 / isManualRoute=0 被丢弃。
⑤ P1：序号成功后才持久化；直接 route 端点 504 不冻结；Delete 无墓碑；
   INIT_PAINT 提前置真；无按 seq 去重。
⑥ 已修复：非 504 回写 PENDING_CONFIRM；504 → NEEDS_REVIEW；resync 回调已注册。
⑦ 验收要按生产形态写测试，并有反向断言。
⑧ 任务卡：现象 / 证据 / 触发 / 后果 / 修复 / 验收 / 回滚。
```

---

## 本轮自测

1. P0 与 P1 的判据分别是什么？为什么不按代码风格分级？
2. P0-1 的触发路径是什么？为什么现有测试没抓到？
3. P0-2 中水位回退会造成哪两种误判？
4. P0-3 里哪些字段的 0 是合法值？丢弃会造成什么业务后果？
5. 五处 P1 分别是什么？各举一个触发条件。
6. 哪三条旧结论已经过时？现在对应的代码事实是什么？
7. 验收 P0-1 的测试应该怎么写？为什么同步回调不够？
8. 一张合格的任务卡必须包含哪些字段？

> 本轮只问这一次。答不出或答错，下一轮开头会详细解答，然后进入第 7 轮（恢复演练：断网、重启、重复投递三种故障下的端到端处置剧本）。

---

# 重启版第 7 轮：恢复演练——断网、重启、重复投递

## 本轮清单

1. 三种故障的共同恢复框架是什么？
2. 断网时客户端如何发现？发现后第一步做什么？
3. 重连后"恢复完成"的判据是什么？
4. 进程重启后，哪些东西还在、哪些必须重建？
5. 重启后如何避免重复下单？
6. 重复投递如何识别与拦截？哪些重复已经在本仓库修过？

---

## 上一轮自测总结+解释

本轮没收到作答，按约定直接给标准答案；不重复考，讲完即进入第 7 轮。

```text
1. P0 / P1 判据
   P0：会让交易决策基于错误状态，或有明确重复下单/资损路径，
       且当前没有兜底。
   P1：会造成状态不一致或运维盲区，但有告警/人工兜底，或触发条件窄。
   不按代码风格分级，因为风格不决定客户会不会下错单。

2. P0-1 触发路径 / 测试为什么没抓到
   gap → _schedule_resync → 同步调用 cb(stream)
   → 生产注册的 refresh_subscription 是 async，返回 coroutine
   → 没人 await，重同步不执行。
   现有测试注册的是同步 calls.append，形态与生产不同，所以绿灯。

3. 水位回退的两种误判
   ① 正常后续序号被误判为跳号 → 误触发 resync；
   ② 水位失去「已应用到哪」的语义 → 去重与缺口判断同时失真。

4. P0-3 中哪些 0 是合法值 / 业务后果
   EMSX_WORKING=0、EMSX_REMAIN_BALANCE=0、EMSX_IS_MANUAL_ROUTE=0、
   EMSX_DAY_FILL=0 等。丢弃会让已停止的路由仍显示在工作、
   剩余量错误、手工标记错误，风控与 UI 据此误判。

5. 五处 P1
   ① 序号成功后才持久化；② 直接 route 端点 504 不冻结；
   ③ Delete 无墓碑且 UPDATE 缺失即插入；④ INIT_PAINT 提前置真；
   ⑤ 无按 seq 去重。

6. 三条过时结论
   ① 非 504 未回写 persist_result → 已在 submission_service 回写；
   ② 504 未置 NEEDS_REVIEW → 已实现并写 audit unknown；
   ③ resync 回调没接线 → 已注册，问题是注册后没 await。

7. 验收 P0-1 的测试怎么写 / 为什么同步回调不够
   注册 async 回调，触发 gap，await 一个 tick，断言被调用且只一次。
   同步回调不会返回 coroutine，覆盖不到「返回值被丢弃」这条路径。

8. 任务卡字段
   现象 / 证据（file:line）/ 触发条件 / 后果 / 修复 /
   验收（可执行断言）/ 回滚方式。
```

一句话总结：**恢复不是"重新连上"，而是"新基线 + 在途意图全部裁决"。**

---

## 知识点 1：共同恢复框架

### 时序图 / 流程图 / 逻辑链

```text
故障发生
	│
	├─ ① 观测：心跳 / 会话状态 / 请求超时 / 进程启动
	├─ ② 判定：未知？降级？断开？
	├─ ③ 冻结：停止对外承诺状态、停止自动重发
	├─ ④ 重建：连接 → 订阅 → INIT_PAINT → EOI → 新基线
	├─ ⑤ 对账：意图账本 vs 新基线
	├─ ⑥ 解冻：所有在途意图裁决完毕
	└─ ⑦ 复盘：时间线 + 判定点 + 缺口
```

```text
三种故障只是「触发点」不同，恢复骨架相同：
	断网     → 触发点是对外连接断开
	重启     → 触发点是进程内存全部丢失
	重复投递 → 触发点不是恢复，而是「同一输入到达多次」
```

### 输入代码

```python
async def recover(reason: str):
    gate.freeze(reason)                 # ③ 冻结
    replica.ready = False
    await connect_with_backoff()        # ④ 重建
    sub.reset()                         # 清缓存与水位
    sub.start()                         # 重新订阅
    await wait_eoi(timeout=...)         # 等快照提交
    await reconcile_intents()           # ⑤ 对账
    gate.unfreeze()                     # ⑥ 解冻
```

### 输出结果

```text
freeze → reconnect → reset → subscribe → EOI → reconcile → unfreeze
任一环节失败：保持冻结，升级告警；不回退到「假装正常」。
```

### 解释（5W1H + 关联）

- **What**：统一恢复流程，三种故障共用。
- **Why**：恢复的核心不是连接，而是"副本重新可信 + 意图有结论"。
- **Who**：客户端恢复编排层。
- **When**：检测到断网、重启完成、或重复输入时。
- **Where**：连接层、订阅层、账本、门禁。
- **How**：冻结 → 重建 → 对账 → 解冻。

**关联**：第 2 轮（重建基线）、第 3 轮（意图账本）、第 5 轮（时间窗口）。

【自测重点】恢复完成 = 新基线 + 在途意图全部裁决，不是"连接成功"。

---

## 知识点 2：断网

### 时序图 / 流程图 / 逻辑链

```text
检测信号（按可靠性排序）：
	① SESSION_STATUS：SessionTerminated / SessionStartupFailure
	② 心跳缺失：EVENT_STATUS=1 每秒一次；连续 N 个周期没到 → 可疑
	③ 请求超时：Event.TIMEOUT → UNKNOWN（只说明这一次请求未知）
	④ 订阅失败：SUBSCRIPTION_STATUS 报错 → connected=False

发现后的第一步：
	不是重连，而是「冻结」——停止用旧副本做任何交易判断。
```

```text
时间线：
	t0 断网
	t1 心跳缺失 / SESSION_STATUS
	t2 freeze：ready=False，停止新单与撤单
	t3 退避重连
	t4 reset：清缓存、清 API_SEQ_NUM 水位、清 init_paint 标志
	t5 resubscribe → INIT_PAINT → EOI
	t6 对账在途意图
	t7 unfreeze
```

### 输入代码

```python
# 代码事实（subscriptions.py:267-284）
elif etype == blpapi.Event.SESSION_STATUS:
    if "SessionTerminated" in mtype or "SessionStartupFailure" in mtype:
        self._connection.connected = False
        return

# 代码事实（subscriptions.py:296-297）
elif etype == blpapi.Event.TIMEOUT:
    continue        # 当前没有心跳看门狗
```

### 输出结果

```text
SESSION_STATUS 终止 → connected=False → 上层冻结
心跳缺失 → 当前不触发任何动作（检测缺口）
```

### 解释（5W1H + 关联）

- **What**：断网的检测、冻结、重连、重建、对账。
- **Why**：断网期间旧副本仍"看起来有数据"，最危险。
- **Who**：连接层检测；恢复编排层动作。
- **When**：网络抖动、券商网关重启、本机网络切换。
- **Where**：`SESSION_STATUS`、心跳、`Event.TIMEOUT`。
- **How**：检测 → 冻结 → reset → 重订阅 → EOI → 对账。

**代码事实**：
- `SESSION_STATUS` 终止会置 `connected=False`。
- `Event.TIMEOUT` 目前只 `continue`，**没有基于心跳缺失的断连检测**——这是一个可观测性缺口：如果对端静默断网，客户端可能长时间不知道。
- `reset()` 会清空订单/路由缓存、`init_paint_done` 与两条 `API_SEQ_NUM` 水位（`subscriptions.py:197-206`），方向正确。

**关联**：第 2 轮知识点 6（重连门禁）、第 6 轮 P0-1（resync 不执行）。

【自测重点】断网第一步是冻结，不是重连；心跳缺失检测目前是缺口。

---

## 知识点 3：重连后的恢复判据

### 时序图 / 流程图 / 逻辑链

```text
「连上了」≠「恢复了」：
	连接成功 → 订阅成功 → INIT_PAINT → EOI
	→ 此时副本才与 EMSX blotter 一致

再加两条：
	① 在途意图全部有结论（SUBMITTED / REJECTED / NEEDS_REVIEW→裁决）
	② 没有未处理的 orphan 或 degraded 标志

三条同时满足才算恢复完成。
```

### 输入代码

```python
def recovery_complete(replica, ledger, gate) -> bool:
    return (
        replica.ready                       # EOI 已到
        and not replica.degraded            # 无缺号
        and ledger.all_inflight_resolved()  # 在途意图都有结论
        and gate.frozen                     # 解冻前仍保持冻结
    )
```

### 输出结果

```text
ready=True, degraded=False, inflight=0 → 可解冻
ready=True, inflight=2（NEEDS_REVIEW）→ 仍冻结，先对账
```

### 解释（5W1H + 关联）

- **What**：恢复完成的三条件。
- **Why**：只等 EOI 会漏掉"命令已发、结果未知"的意图。
- **Who**：恢复编排层。
- **When**：每次重连后。
- **Where**：订阅状态 + 意图账本 + 门禁。
- **How**：三条件 AND，全部满足才解冻。

**关联**：第 3 轮知识点 3（UNKNOWN 对账）、第 5 轮窗口 ⑤。

【自测重点】EOI 只证明副本可信；意图账本还要单独对平。

---

## 知识点 4：进程重启

### 时序图 / 流程图 / 逻辑链

```text
重启后仍在（持久化）：
	✅ 意图账本（DB）
	✅ EMSX_REQUEST_SEQ 水位（watermark 表，只升不降）
	✅ 审计日志
	✅ 订单/路由展示表（若仓库开启持久化）

重启后丢失（内存）：
	❌ 订阅缓存与 ready 标志
	❌ API_SEQ_NUM 水位
	❌ 在途 coroutine / resync 任务
	❌ orphan 缓冲

结论：持久化的订单表只能当「展示缓存」，
     不能当「交易校验依据」，直到 EOI 完成。
```

### 输入代码

```python
async def on_process_start():
    last = await watermark.get("emsx_request_seq")
    handler.restore_request_seq(last)       # 只升不降
    service.connect()
    replica.mark_stale()                    # 展示表标记为不可用于校验
    await wait_eoi()
    await reconcile_intents()
    replica.mark_trusted()
```

### 输出结果

```text
启动 → seq 恢复到 last（不降）→ 连接 → EOI → 对账 → trusted
```

### 解释（5W1H + 关联）

- **What**：重启后的恢复顺序。
- **Why**：内存全部丢失，只有持久化数据可用；展示表可能落后。
- **Who**：启动流程与恢复编排层。
- **When**：进程启动。
- **Where**：watermark 表、意图账本、订阅层。
- **How**：先恢复序号 → 再连接 → 等 EOI → 再对账 → 再解冻。

**代码事实**：
- `main.py:317` 启动时 `restore_request_seq(last_seq)`；`restore_request_seq` 只升不降。
- `watermark.upsert` 只升不降（`watermark.py:26-29`）。
- 但 `_persist_seq` 目前在请求成功后才调用（第 6 轮 P1-1），超时那一条不会持久化。

**关联**：第 3 轮知识点 5（先持久化）、第 6 轮 P1-1。

【自测重点】重启后的持久化订单表只是展示缓存；EOI 前不能用于交易校验。

---

## 知识点 5：重启后如何避免重复下单

### 时序图 / 流程图 / 逻辑链

```text
重复下单的三个入口：
	① 重启后复用 EMSX_REQUEST_SEQ → 服务端（若认）无法区分
	② 账本里 NEEDS_REVIEW 被误当失败 → 重新提交
	③ 用户/前端看到 504 → 手动重试

防法：
	① 序号只升不降 + 发送前持久化
	② NEEDS_REVIEW 冻结，先对账后裁决
	③ 入口幂等键（意图 key / REF_ID）+ 在途拒绝
```

### 输入代码

```python
def resubmit_allowed(intent, ledger) -> bool:
    if intent.ref_id and ledger.exists(ref_id=intent.ref_id):
        return False                    # 同一意图已存在
    if ledger.status(intent.key) in {"NEEDS_REVIEW", "PENDING_CONFIRM", "CONFIRMING"}:
        return False                    # 在途或未知，先对账
    return True
```

### 输出结果

```text
同一 REF_ID 第二次提交 → 拒绝
NEEDS_REVIEW 状态下重试 → 拒绝，转对账
```

### 解释（5W1H + 关联）

- **What**：重启后的重复下单防护。
- **Why**：重启会丢失"刚刚发过"的记忆，只剩持久化账本。
- **Who**：入口层与账本。
- **When**：重启后、用户重试时。
- **Where**：提交入口、意图账本。
- **How**：唯一键 + 状态门禁 + 序号单调。

**关联**：第 3 轮知识点 1/4/5；第 6 轮 P1-1/P1-2。

【自测重点】重启后防重的核心是「账本唯一键 + NEEDS_REVIEW 冻结」，不是"小心一点"。

---

## 知识点 6：重复投递

### 时序图 / 流程图 / 逻辑链

```text
三类重复：
	① 事件重复：同一 API_SEQ_NUM 到达多次
	② 命令重复：同一意图/REF_ID 被提交多次
	③ 消费重复：多个订阅线程抢同一 session

识别：
	① seq <= last_applied
	② REF_ID / 意图 key 已存在
	③ 线程数 > 1（启动时检查）

拦截：
	① 去重挡在副作用之前
	② 唯一约束
	③ start 前先 stop，保证线程恒定
```

### 输入代码

```python
# 代码事实（subscriptions.py:164-186）：先 stop 再 start，避免多线程重复消费
def start(self):
    self.stop()                 # 幂等：线程数恒为 1
    if self._sub_thread is not None and self._sub_thread.is_alive():
        logger.warning("still alive after stop — skip duplicate start")
        return
    self._sub_thread = threading.Thread(target=self._subscription_loop, daemon=True)
    self._sub_thread.start()
```

### 输出结果

```text
重连 5 次 → 线程数仍为 1
重复 seq=42 → 第二次被丢弃（修复后）
```

### 解释（5W1H + 关联）

- **What**：三类重复的来源、识别与拦截。
- **Why**：重复的副作用不幂等（广播、审计、回调、下单）。
- **Who**：订阅层、入口层、启动流程。
- **When**：重连、重试、重复点击、进程重启。
- **Where**：`_track_api_seq_num`、意图账本、订阅线程。
- **How**：seq 去重、唯一约束、线程单例。

**代码事实**：订阅线程叠加已在 `start()` 里修复（先 `stop`，且旧线程卡住时宁可不启动第二份）。  
**仍缺**：事件级按 `API_SEQ_NUM` 去重尚未实现（第 6 轮 P1-5）；目前重复事件会重复合并/广播。

**关联**：第 2 轮知识点 1（重复）、第 6 轮 P1-5。

【自测重点】重复投递的拦截必须发生在副作用之前；线程叠加是已修过的第三类重复。

---

## 知识点 7：三种故障的验收表

### 时序图 / 流程图 / 逻辑链

```text
故障      观测信号                首动作          恢复判据              反向断言
─────────────────────────────────────────────────────────────────────────────
断网      心跳缺失/SESSION_STATUS  冻结             EOI+心跳+意图裁决      重连期间无新单
重启      进程启动                 恢复 seq+标 stale EOI+账本全终态        无重复 seq/订单
重复投递  同 seq/同意图            丢弃/合并        副作用一次             计数不变
```

### 输入代码

```python
ACCEPTANCE = {
    "network": {
        "observe": ["heartbeat_missing", "session_terminated"],
        "first_action": "freeze",
        "done": ["eoi", "heartbeat_ok", "inflight_resolved"],
        "reverse": "no_new_orders_while_frozen",
    },
    "restart": {
        "observe": ["process_start"],
        "first_action": "restore_seq_and_mark_stale",
        "done": ["eoi", "ledger_terminal"],
        "reverse": "no_duplicate_seq",
    },
    "duplicate": {
        "observe": ["same_api_seq_num", "same_intent_key"],
        "first_action": "drop_or_merge",
        "done": ["side_effect_once"],
        "reverse": "counter_unchanged",
    },
}
```

### 输出结果

```text
每个故障都有：可观测信号、首动作、完成判据、反向断言。
```

### 解释（5W1H + 关联）

- **What**：三行验收表。
- **Why**：演练不是"跑一遍看看"，而是有通过/失败标准。
- **Who**：演练执行者与评审者。
- **When**：每次恢复逻辑改动后。
- **Where**：测试环境 + 故障注入。
- **How**：正反断言同时成立才算通过。

**关联**：第 6 轮知识点 4（验收方式）。

【自测重点】恢复演练必须有反向断言：不仅"恢复了"，还要"没多做"。

---

## 自测重点卡片

```text
① 恢复框架：观测 → 判定 → 冻结 → 重建 → 对账 → 解冻 → 复盘。
② 断网第一步是冻结，不是重连；心跳缺失检测目前是缺口。
③ 恢复完成三条件：EOI + 无缺号 + 在途意图全部裁决。
④ 重启后：账本/序号/审计还在；缓存/水位/在途任务全丢。
⑤ 持久化的订单表只是展示缓存，EOI 前不能用于交易校验。
⑥ 重启防重：账本唯一键 + NEEDS_REVIEW 冻结 + 序号只升不降。
⑦ 重复三类：事件重复、命令重复、消费重复；拦截要在副作用之前。
⑧ 演练要有反向断言：恢复了，且没有多做。
```

---

## 本轮自测

1. 三种故障的共同恢复框架有哪七步？
2. 断网时有哪些检测信号？为什么第一步是冻结而不是重连？
3. 重连后"恢复完成"的三个条件是什么？只有 EOI 为什么不够？
4. 进程重启后，哪些东西还在、哪些必须重建？
5. 为什么持久化的订单表不能直接用于交易校验？
6. 重启后避免重复下单的三个手段是什么？
7. 重复投递有哪三类？本仓库已经修过哪一类？
8. 恢复演练的反向断言是什么？各举一例。

> 本轮只问这一次。答不出或答错，下一轮开头会详细解答，然后进入第 8 轮（把前七轮收敛成一页协议速查表：对象、编号、状态、断点、恢复动作）。

---

# 重启版第 8 轮：一页协议速查表

## 本轮清单

1. 把前七轮压成五张表：对象、编号、状态、断点、恢复。
2. 哪些字段是"事实"，哪些是"待确认假设"？
3. 遇到一个现场问题，按什么顺序查这五张表？
4. 哪些结论最容易记反？

---

## 上一轮自测总结+解释

本轮没收到作答，按约定直接给标准答案；不重复考，讲完即进入第 8 轮。

```text
1. 恢复七步
   观测 → 判定 → 冻结 → 重建 → 对账 → 解冻 → 复盘。

2. 断网检测信号 / 为什么先冻结
   信号：SESSION_STATUS 终止、心跳缺失、请求 TIMEOUT、订阅失败。
   先冻结：旧副本仍「看起来有数据」，不冻结就会拿错状态做交易判断；
   重连本身不修复「正在被使用的错误状态」。

3. 恢复完成三条件 / 为什么只有 EOI 不够
   EOI + 无缺号 + 在途意图全部裁决。
   EOI 只证明副本与 blotter 一致，不证明「我发过的命令」都有结论。

4. 重启后还在 / 丢失
   还在：意图账本、EMSX_REQUEST_SEQ 水位、审计、持久化展示表。
   丢失：订阅缓存、ready 标志、API_SEQ_NUM 水位、在途任务、orphan 缓冲。

5. 为什么持久化订单表不能直接用于交易校验
   它可能落后于 blotter；只有 EOI 才证明与 EMSX 一致。
   EOI 前用它判断重复/敞口，可能假阴性或假阳性。

6. 重启防重三手段
   序号只升不降 + 发送前持久化；NEEDS_REVIEW 冻结后对账；
   入口幂等键 + 在途拒绝。

7. 重复三类 / 已修哪类
   事件重复（同 seq）、命令重复（同意图/REF_ID）、消费重复（多线程）。
   已修消费重复：start 先 stop，线程数恒为 1。

8. 反向断言举例
   断网：冻结期间没有新单。
   重启：没有重复的 seq / 订单。
   重复投递：副作用计数不变。
```

一句话总结：**先查编号归属，再查状态合法性，最后查断点动作；三者都对，结论才成立。**

---

## 知识点 1：对象链

### 时序图 / 流程图 / 逻辑链

```text
Session（连接）
	└─ Service（//blp/emapisvc）
	     ├─ Request ──sendRequest──▶ EMSX（R 平面）
	     └─ Subscription ◀──push─── EMSX（S 平面）

Event（收件批次）
	└─ Message（一条消息）
	     └─ Element（一个字段）
```

### 输入代码

```python
session.start()
session.openService("//blp/emapisvc")
service = session.getService("//blp/emapisvc")
request = service.createRequest("RouteEx")
session.sendRequest(request, correlationId=blpapi.CorrelationId())
```

### 输出结果

```text
R: Event.RESPONSE / ErrorInfo / Event.TIMEOUT
S: Event.SUBSCRIPTION_DATA → Message → Element
```

### 解释（5W1H + 关联）

| 对象 | 作用 | 谁创建 | 生命周期 |
|---|---|---|---|
| Session | 到 Bloomberg 的连接 | 客户端 | 连接期间 |
| Service | 能力集合 | Bloomberg | 连接期间 |
| Request | 一条命令 | 客户端 | 一次请求 |
| Subscription | 一条状态流 | 客户端 | 订阅期间 |
| Event | 一次收件批次 | blpapi | 一次 nextEvent |
| Message | 一条消息 | EMSX | 随 Event |
| Element | 一个字段 | EMSX | 随 Message |

**关联**：第 1 轮知识点 2。

【自测重点】`Event → Message → Element` 是三层，不是一层。

---

## 知识点 2：编号表

### 时序图 / 流程图 / 逻辑链

```text
CorrelationID    信封号：这一条请求/订阅
EMSX_SEQUENCE    订单号：订单业务键
EMSX_ROUTE_ID    子单号：父订单内唯一
API_SEQ_NUM      日志号：订阅流顺序与缺口
EMSX_REQUEST_SEQ 指令号：客户端命令序号
REF_ID           便签号：客户端引用键（第 6 个）
```

### 输入代码

```python
cid = blpapi.CorrelationId()
seq = msg.getElementAsInt32("EMSX_SEQUENCE")
route_id = msg.getElementAsInt32("EMSX_ROUTE_ID")
api_seq = msg.getElementAsInt32("API_SEQ_NUM")
```

### 输出结果

```text
CorrelationID     = 客户端对象，不进入业务库
EMSX_SEQUENCE     = 4116181
EMSX_ROUTE_ID     = 7
API_SEQ_NUM       = 42
```

### 解释（5W1H + 关联）

| 编号 | 作用域 | 生成方 | 用途 | 不是什么 |
|---|---|---|---|---|
| CorrelationID | 单次传输 | 客户端 | 请求/响应配对 | 订单号 |
| EMSX_SEQUENCE | 订单 | EMSX | 业务键 | 日志号 |
| EMSX_ROUTE_ID | 父订单内 | EMSX | 路由键的一部分 | 全局主键 |
| API_SEQ_NUM | 订阅流/会话 | EMSX | 排序、去重、缺口 | 订单号 |
| EMSX_REQUEST_SEQ | 客户端命令 | 客户端 | 去重、审计 | 已证实的服务端幂等键 |
| REF_ID | 跨平面 | 客户端 | 辅助对账 | 主键（两侧字段名不同、值不保证相等） |

**关联**：第 1 轮知识点 5、第 3 轮知识点 1/2。

【自测重点】业务键、日志号、信封号、便签号四类不能互换。

---

## 知识点 3：状态表

### 时序图 / 流程图 / 逻辑链

```text
订单级：
	NEW → SENT → WORKING → PARTFILLED → FILLED
	WORKING → ASSIGN（全部路由无成交撤销）
	任意 live → EXPIRED（收盘 + 8h）
	E2E：ORD-PEND / MOD-PEND / CXL-PEND

路由级：
	SENT → WORKING → PARTFILLED → FILLED
	SENT/WORKING → REJECTED
	WORKING → CANCEL
	CXLREQ → CXLREJ（拒）/ CANCEL（成）
	REPPEN / CXLRPRQ → CXLREP（成）/ CXLRPRJ（拒）
```

### 输入代码

```python
STOP = {"FILLED", "EXPIRED", "CANCEL", "CANCELLED", "ASSIGN",
        "REJECTED", "DONE", "BUST"}
CANCELLABLE_ORDER = {"NEW", "WORKING", "PARTFILLED"}
CANCELLABLE_ROUTE = {"SENT", "WORKING", "PARTFILLED", "QUEUED", "HOLD"}
```

### 输出结果

```text
can_cancel("WORKING") → True
can_cancel("FILLED")  → False
```

### 解释（5W1H + 关联）

| 层 | 值 | 备注 |
|---|---|---|
| 订单 | NEW, WORKING, PARTFILLED, FILLED, EXPIRED, CXL-PEND, ORD-PEND, MOD-PEND | 文档值表；SENT/ASSIGN/PARTFILL 只出现在跃迁表（不自洽） |
| 路由 | SENT, WORKING, PARTFILLED, FILLED, CANCEL, CXLREQ, CXLREJ, CXLREP, CXLRPRQ, CXLRPRJ, REPPEN, REJECTED, DONE, QUEUED, HOLD, BUST, CORRECTED, ROUTE-ERR, OMS-PEND, A-SENT, ALLOCATED, OA-SENT | E2E/STP/AIM 专用值见第 4 轮 |
| EVENT_STATUS | 1 心跳 / 4 INIT_PAINT / 6 NEW / 7 UPDATE / 8 DELETE / 11 EOI | 订阅控制面 |

**归一化规则**：未知值保留原文；`PARTFILL`/`PARTFILLED` 都认；有损映射（`EXPIRED→CANCELLED`）必须保留原值或单独状态。

**关联**：第 4 轮全部知识点。

【自测重点】状态是观测值，可以跳级；不能拿路径完整性做校验。

---

## 知识点 4：断点表

### 时序图 / 流程图 / 逻辑链

```text
R 侧：
	① 客户端 Event.TIMEOUT → UNKNOWN
	② 响应丢失 / 只有 PARTIAL_RESPONSE
	③ 服务端 TIMEOUT → 明确未执行

S 侧：
	④ EOI 未到 → 副本不可信
	⑤ 缺号 → degraded
	⑥ 重连 → 新 session

交汇：
	⑦ S 先到、R 未到 → orphan
	⑧ REF_ID 未回传 → 只能靠业务键
	⑨ 建单早于订阅 → 落在 INIT_PAINT
	⑩ 建单晚于 EOI → 以 New(6) 到达
```

### 输入代码

```python
BREAKPOINTS = {
    "R_TIMEOUT": "NEEDS_REVIEW + 对账，不重发",
    "S_NOT_READY": "门禁拒绝或标记未校验",
    "S_GAP": "degraded + resync",
    "S_RECONNECT": "ready=False, last_seq=0, 等 EOI",
    "ORPHAN": "缓冲，等 R 回执按业务键绑定",
}
```

### 输出结果

```text
每个断点都有确定动作；没有「静默吞掉」的路径。
```

### 解释（5W1H + 关联）

| 断点 | 观测信号 | 客户端动作 |
|---|---|---|
| R 超时 | 504 / Event.TIMEOUT | 冻结意图，对账，不重发 |
| 响应丢失 | 无 RESPONSE | 同上；按业务键查询 |
| 服务端 TIMEOUT | ErrorInfo | 明确失败，可回退重试 |
| EOI 未到 | init_paint_done=False | 禁止交易校验 |
| 缺号 | API_SEQ_NUM 跳号 | degraded + resync |
| 重连 | 新 session | 清水位、等 EOI |
| S 先到 | orphan | 缓冲，REF_ID/业务键绑定 |
| REF_ID 缺失 | 订阅侧无值 | 业务键兜底 |
| 建单早于订阅 | INIT_PAINT | 正常入库 |
| 建单晚于 EOI | New(6) | 正常入库 |

**关联**：第 5 轮知识点 5/6。

【自测重点】断点是设计的一部分；每个断点必须有一行动作。

---

## 知识点 5：恢复动作表

### 时序图 / 流程图 / 逻辑链

```text
统一骨架：
	观测 → 判定 → 冻结 → 重建 → 对账 → 解冻 → 复盘
```

### 输入代码

```python
async def recover(reason):
    gate.freeze(reason)
    replica.ready = False
    await connect_with_backoff()
    sub.reset()
    sub.start()
    await wait_eoi()
    await reconcile_intents()
    gate.unfreeze()
```

### 输出结果

```text
任一环节失败 → 保持冻结 + 告警，不回退到「假装正常」。
```

### 解释（5W1H + 关联）

| 故障 | 首动作 | 完成判据 | 反向断言 |
|---|---|---|---|
| 断网 | 冻结 | EOI + 心跳恢复 + 意图裁决 | 冻结期间无新单 |
| 重启 | 恢复 seq + 标记 stale | EOI + 账本全终态 | 无重复 seq/订单 |
| 重复投递 | 去重/合并 | 副作用只发生一次 | 计数不变 |

**关联**：第 7 轮全部知识点。

【自测重点】恢复完成不是“连上了”，是三条件同时满足。

---

## 知识点 6：一页速查卡

### 时序图 / 流程图 / 逻辑链

```text
┌──────────────────────────────────────────────────────────────────┐
│ EMSX 协议速查（单页）                                             │
├──────────────────────────────────────────────────────────────────┤
│ 1. 两平面                                                         │
│    R = 命令总线：只回答受理/拒绝/未知                              │
│    S = 复制日志：快照(4) → EOI(11) → 6/7/8 + 心跳(1)               │
│                                                                  │
│ 2. 五个核心编号                                                    │
│    CorrelationID  = 信封（配对）                                   │
│    EMSX_SEQUENCE  = 订单业务键                                     │
│    EMSX_ROUTE_ID  = 子单键（EMSX_SEQUENCE + ID）                   │
│    API_SEQ_NUM    = 日志号（排序/去重/缺口）                       │
│    EMSX_REQUEST_SEQ = 客户端命令序号（非服务端幂等保证）            │
│    REF_ID         = 便签（辅助对账，非主键）                        │
│                                                                  │
│ 3. 三结果                                                         │
│    ACCEPTED / REJECTED / UNKNOWN                                │
│    UNKNOWN → 冻结 + 对账，绝不自动重发                             │
│                                                                  │
│ 4. 副本规则                                                       │
│    EOI 前不可信；缺号 → degraded + resync                         │
│    Update 只带动态字段：缺席≠空，0 是合法值                        │
│    删除留墓碑；重连清水位、等 EOI                                  │
│                                                                  │
│ 5. 状态                                                           │
│    订单：NEW→SENT→WORKING→PARTFILLED→FILLED；WORKING→ASSIGN       │
│    路由：SENT→WORKING→PARTFILLED→FILLED；CXLREQ→CANCEL/CXLREJ     │
│    状态是观测值：可跳级，不能校验路径                               │
│                                                                  │
│ 6. 断点 → 动作                                                     │
│    R 超时 → NEEDS_REVIEW；S 未就绪 → 门禁；缺号 → resync           │
│    orphan → 缓冲；REF_ID 缺失 → 业务键；Delete 后 → 看 STATUS      │
│                                                                  │
│ 7. 恢复                                                           │
│    观测→判定→冻结→重建→对账→解冻→复盘                              │
│    完成 = EOI + 无缺号 + 在途意图全部裁决                           │
└──────────────────────────────────────────────────────────────────┘
```

### 输入代码

```python
# 现场排查顺序
def diagnose(symptom):
    check_id_scope(symptom)      # 1. 这是哪个编号的问题？
    check_state_legality(symptom)  # 2. 这个状态值合法吗？
    check_breakpoint(symptom)    # 3. 命中哪个断点？
    return action_for(symptom)   # 4. 执行对应动作
```

### 输出结果

```text
编号 → 状态 → 断点 → 动作：四步定位，不跳步。
```

### 解释（5W1H + 关联）

- **What**：前七轮的单页压缩。
- **Why**：现场排查需要顺序，不需要重新推导。
- **Who**：值班/开发/评审共用。
- **When**：定位问题时。
- **Where**：本文档第 8 轮。
- **How**：四步定位法。

**关联**：第 1–7 轮全部。

【自测重点】排查顺序是「编号 → 状态 → 断点 → 动作」，不是从代码开始。

---

## 自测重点卡片

```text
① 两平面：R 命令、S 状态；响应不是状态。
② 五个核心编号：信封、订单、子单、日志、命令；REF_ID 是第六个辅助键。
③ 三结果：受理、拒绝、未知；未知冻结对账，不重发。
④ 副本：EOI 是提交点；缺号重建；0 是合法值；删除留墓碑。
⑤ 状态：可跳级；观测值不是协议保证。
⑥ 断点：每个都有确定动作。
⑦ 恢复：完成 = EOI + 无缺号 + 意图裁决。
⑧ 排查顺序：编号 → 状态 → 断点 → 动作。
```

---

## 本轮自测

1. 对象链有哪三层？各自的生命周期是什么？
2. 五个核心编号分别管什么？REF_ID 为什么不算核心键？
3. 一条请求的三种结果是什么？UNKNOWN 的默认动作是什么？
4. 订阅的提交点是什么？为什么缺号必须重建？
5. 为什么 `Update` 里 `0` 必须写入，而缺席不能当空？
6. 订单与路由的状态机各举一条主要路径。
7. 端到端断点至少说出六个，并给出对应动作。
8. 现场排查的四步顺序是什么？为什么不能从代码开始？

> 本轮只问这一次。答不出或答错，下一轮开头会详细解答，然后进入第 9 轮（把速查表用于三个真实案例：RouteEx 成功但未工作、看板漏单、撤单一直 CXLREQ）。

---

# 重启版第 9 轮：案例推演——三个真实故障

## 本轮清单

1. `RouteEx` 受理了，但路由一直不工作，怎么查？
2. 看板漏单，怎么区分是订阅问题、过滤问题还是订单根本没建？
3. 撤单一直停在 `CXLREQ`，什么时候该等、什么时候该升级？
4. 三个案例的共同排查方法是什么？

---

## 上一轮自测总结+解释

本轮没收到作答，按约定直接给标准答案；不重复考，讲完即进入第 9 轮。

```text
1. 对象链三层 / 生命周期
   Session → Service → Request/Subscription；
   Event → Message → Element。
   Session/Service 随连接；Request 一次性；Subscription 持续；
   Event 一次 nextEvent；Message 随 Event；Element 随 Message。

2. 五个核心编号 / REF_ID 为什么不算
   信封（CorrelationID）、订单（EMSX_SEQUENCE）、子单（EMSX_ROUTE_ID）、
   日志（API_SEQ_NUM）、命令（EMSX_REQUEST_SEQ）。
   REF_ID 是第六个辅助键：两侧字段名不同、值不保证相等、
   长度 15、AIM 不可用，所以不能当主键。

3. 三种结果 / UNKNOWN 默认动作
   ACCEPTED、REJECTED、UNKNOWN。
   UNKNOWN → 冻结 + 对账，绝不自动重发。

4. 提交点 / 缺号为什么重建
   EOI 是提交点。缺掉的事件里可能有 Delete 或关键状态跃迁，
   后续快照补不回“中间发生过什么”，只能重建基线。

5. 0 为什么必须写入 / 缺席为什么不能当空
   Update 只带变化字段；出现 0 表示真的变成 0（WORKING=0 等），
   缺席表示这次没变。把缺席当空或丢弃 0，都会写坏状态。

6. 两条主要状态路径
   订单：NEW → SENT → WORKING → PARTFILLED → FILLED。
   路由：SENT → WORKING → PARTFILLED → FILLED，
        或 CXLREQ → CANCEL / CXLREJ。

7. 六个断点与动作
   R 超时 → NEEDS_REVIEW；响应丢失 → 查询对账；
   EOI 未到 → 禁交易校验；缺号 → resync；
   重连 → 清水位等 EOI；S 先到 → orphan 缓冲。

8. 四步排查顺序 / 为什么不从代码开始
   编号 → 状态 → 断点 → 动作。
   同一现象可能来自协议、通道或状态层；从代码开始容易
   在错误层里打补丁。
```

一句话总结：**先定位"哪一层、哪个编号"，再谈"为什么"。**

---

## 知识点 1：RouteEx 受理但路由不工作

### 时序图 / 流程图 / 逻辑链

```text
t0  RouteEx → RESPONSE ACCEPTED（R 平面说：请求受理）
t1  S 平面出现 route 行，EMSX_STATUS = SENT
t2  broker ack → WORKING
t3  fills → PARTFILLED → FILLED

t2 不来的分支：
	├─ 仍 SENT：broker 未确认
	├─ QUEUED：等到 release time 才发
	├─ OMS-PEND：买方 OMS 合规检查中
	├─ REJECTED：broker 拒绝（R 已受理，S 拒绝）
	├─ ROUTE-ERR：路由错误，需联系 EMSX desk
	└─ 看板无此行：S 平面断点（EOI/缺号/未订阅）
```

### 输入代码

```python
route = cache.routes.get(f"{seq}.{route_id}")
if route is None:
    print("S 平面没有该路由：查 EOI / 缺号 / 订阅")
else:
    print(route.status, route.working, route.filled)
```

### 输出结果

```text
None                → S 平面问题，不是 broker 问题
SENT 0 0            → 已发送，等 broker 确认
QUEUED 0 0          → 等 release time
OMS-PEND 0 0        → 合规检查中
REJECTED 0 0        → broker 拒绝，看 reasonCode/reasonDesc
WORKING 100 0       → 正常工作中
```

### 解释（5W1H + 关联）

- **What**：R 受理只代表请求入队；路由是否工作由 S 状态决定。
- **Why**：broker 确认、释放时间、合规检查、拒绝都发生在 R 之后。
- **Who**：EMSX/broker 决定状态；客户端只观测。
- **When**：从 `RESPONSE` 到 `WORKING` 之间。
- **Where**：`/route` 订阅的 `EMSX_STATUS`。
- **How**：先确认路由行是否存在，再读状态，再决定等待/升级。

**排查顺序**：

```text
① 业务键：(EMSX_SEQUENCE, EMSX_ROUTE_ID) 是否对得上
② 行是否存在：不存在 → S 平面（EOI/缺号/未订阅）
③ 状态是什么：SENT / QUEUED / OMS-PEND / REJECTED / ROUTE-ERR
④ 状态多久没变：超过业务 SLA 再升级
```

**处置纪律**：不要因为"没工作"就重发 `RouteEx`；先确认 S 平面是否真的没有该路由。重发可能产生第二条路由。

**关联**：第 4 轮知识点 2/3；第 5 轮断点表。

【自测重点】R 受理 ≠ 路由工作；先查 S 行是否存在，再查状态。

---

## 知识点 2：看板漏单

### 时序图 / 流程图 / 逻辑链

```text
看板漏单
	├─ 副本未就绪：init_paint_done=False（EOI 未到）
	├─ 缺号：degraded=True
	├─ 重连后未完成 EOI
	├─ 作用域/过滤：不在该用户/团队的 blotter
	├─ 建单晚于 EOI，但 New(6) 因缺号丢失
	└─ 查询接口有、订阅没有 → S 平面问题
```

```text
交叉验证：
	R 查询（当前快照） vs S 副本（持续流）
	两者都有 → 正常
	查询有、副本无 → S 平面断点
	两者都无 → 订单没建 / 不在该账户或团队
```

### 输入代码

```python
print("order EOI:", cache.init_paint_done)
print("route EOI:", cache.route_init_paint_done)
print("order seq:", cache.last_order_api_seq_num)
print("subscription_failed:", cache.subscription_failed)

snapshot = await query_orders()          # R 平面快照
print("query count:", len(snapshot), "cache count:", len(cache.orders))
```

### 输出结果

```text
EOI=False                     → 副本还在初始化，不能判断「漏单」
seq 跳号 / degraded=True      → S 平面缺号，需 resync
query 有、cache 无            → 订阅路径问题
query 无、cache 无            → 订单未创建或不在作用域
```

### 解释（5W1H + 关联）

- **What**：漏单可能来自副本、订阅、作用域或订单本身。
- **Why**：看板是副本，不是真相源；先确认副本是否可信。
- **Who**：客户端排查；EMSX 提供查询快照。
- **When**：用户报告"看不到某单"时。
- **Where**：`init_paint_done`、`API_SEQ_NUM`、查询接口。
- **How**：先看副本就绪，再交叉验证查询。

**关键区分**：
- EOI 前"漏单"是伪命题——副本本来就不完整。
- 查询有、副本无，才是真正的订阅断点。
- 两者都无，不要改订阅代码，先查订单作用域与创建结果。

**关联**：第 2 轮知识点 5/6；第 5 轮断点表。

【自测重点】EOI 前的"漏单"不是漏单；查询与副本要交叉验证。

---

## 知识点 3：撤单卡在 CXLREQ

### 时序图 / 流程图 / 逻辑链

```text
撤单请求 ACCEPTED
	→ S: CXLREQ（撤单在途）
	→ broker 接受 → CANCEL
	→ broker 拒绝 → CXLREJ
	→ 一直 CXLREQ？

分支：
	├─ < SLA：正常在途，等待
	├─ > SLA 且 S 健康：broker 未回，升级 EMSX desk
	├─ > SLA 且 S 有缺口：可能 CXLREJ/CANCEL 丢了 → resync
	└─ 路由已 DONE / 不支持撤单：可能永远不回
```

### 输入代码

```python
route = cache.routes.get(f"{seq}.{route_id}")
print(route.status, "in CXLREQ for", seconds_in_state(route))

if seconds_in_state(route) > SLA and not cache.degraded:
    escalate_to_emsx_desk(seq, route_id)
```

### 输出结果

```text
CXLREQ < SLA                 → 等待，不重复发
CXLREQ > SLA，S 健康          → 升级 broker/EMSX desk
CXLREQ > SLA，S 有缺口        → resync 后重判
CXLREQ 后收到 CXLREJ          → 撤单失败，订单仍工作
```

### 解释（5W1H + 关联）

- **What**：`CXLREQ` 是"撤单请求在途"，不是失败也不是成功。
- **Why**：broker 处理需要时间；S 平面可能丢最终状态。
- **Who**：broker 决定结果；客户端负责等待与升级。
- **When**：撤单请求受理后到终态之间。
- **Where**：路由 `EMSX_STATUS`；E2E 订单级 `CXL-PEND`。
- **How**：SLA 内等待；超时先查 S 健康，再升级；不重复发。

**处置纪律**：
- `CXLREQ` 期间重复发撤单，可能触发 broker 重复处理。
- 收到 `CXLREJ` 后订单仍在工作，是否重试是业务决策。
- 先排除 S 平面缺口，再怀疑 broker——否则会把"没收到"当成"没发生"。

**关联**：第 5 轮知识点 4；第 4 轮知识点 3。

【自测重点】`CXLREQ` 是在途；超时先查 S 健康，再升级，不重复发。

---

## 知识点 4：三个案例的共同方法

### 时序图 / 流程图 / 逻辑链

```text
统一四步：
	① 定位编号：这是订单、路由、命令还是日志的问题？
	② 定位层：R 回执、S 推送、客户端缓存，哪一层缺失？
	③ 定位状态：状态值合法吗？在途还是终态？停了多久？
	④ 定位断点：命中哪一行断点表？执行对应动作。
```

```text
禁止的顺序：
	❌ 先改代码
	❌ 先重发请求
	❌ 先猜 broker
	✅ 先证明「哪一层没有」，再决定动作
```

### 输入代码

```python
def triage(symptom):
    layer = locate_layer(symptom)       # R / S / client
    key = locate_business_key(symptom)  # order / route / command
    state = read_state(key)             # status + duration
    bp = match_breakpoint(layer, state)
    return ACTION[bp]
```

### 输出结果

```text
层 + 键 + 状态 + 断点 → 动作
四者缺一，结论都可能是猜的。
```

### 解释（5W1H + 关联）

- **What**：三个案例共用的排查骨架。
- **Why**：症状相同，根因可能在不同层；先分层能避免误修。
- **Who**：值班与开发。
- **When**：任何"看起来不对"的现场。
- **Where**：速查表的五张表。
- **How**：四步定位，先证明缺失层，再动作。

**关联**：第 8 轮知识点 6（四步排查）。

【自测重点】先证明哪一层没有，再决定动作；不要先改代码或重发。

---

## 自测重点卡片

```text
① RouteEx 受理 ≠ 工作；先查 S 行是否存在，再读状态。
② 路由无行 → S 平面断点；有行 → SENT/QUEUED/OMS-PEND/REJECTED/ROUTE-ERR。
③ EOI 前的「漏单」不是漏单；查询与副本交叉验证。
④ 查询有、副本无 → 订阅问题；两者都无 → 订单未建或不在作用域。
⑤ CXLREQ 是在途；SLA 内等待，超时先查 S 健康再升级。
⑥ 不重复发撤单；CXLREJ 后订单仍工作。
⑦ 共同四步：编号 → 层 → 状态 → 断点。
⑧ 先证明缺哪层，再改代码/重发。
```

---

## 本轮自测

1. `RouteEx` 返回 ACCEPTED 后，路由可能处于哪些状态？各代表什么？
2. 看板上找不到某条路由，第一步查什么？为什么不是先重发？
3. 看板漏单时，如何用查询接口与副本交叉验证？三种组合各说明什么？
4. EOI 之前的“漏单”为什么是伪命题？
5. `CXLREQ` 是什么状态？SLA 内与超时后的动作分别是什么？
6. 为什么 `CXLREQ` 超时后要先查 S 平面健康，而不是直接找 broker？
7. 三个案例的共同排查四步是什么？
8. 为什么“先改代码/先重发”是错误顺序？

> 本轮只问这一次。答不出或答错，下一轮开头会详细解答，然后进入第 10 轮（收束：把八轮内容整理成可执行的检查清单与下一步行动项）。

---

# 重启版第 10 轮：收束——检查清单与行动项

## 本轮清单

1. 上线前必须逐项确认什么？
2. 故障发生时，按什么顺序处置？
3. 修复完成后，怎样证明真的修好了？
4. 下一步行动项怎么排优先级？

---

## 上一轮自测总结+解释

本轮没收到作答，按约定直接给标准答案；不重复考，讲完即进入第 10 轮。

```text
1. RouteEx ACCEPTED 后路由可能的状态
   SENT（已发给 broker，等确认）、QUEUED（等 release time）、
   OMS-PEND（合规检查）、WORKING（broker 已确认）、
   REJECTED（broker 拒绝）、ROUTE-ERR（路由错误）；
   也可能 S 平面没有行（EOI/缺号/未订阅）。

2. 找不到路由第一步 / 为什么不是先重发
   先按 (EMSX_SEQUENCE, EMSX_ROUTE_ID) 查 S 缓存行是否存在。
   重发可能产生第二条路由；若行不存在，根因在 S 平面，重发不解决。

3. 查询与副本交叉验证的三种组合
   两者都有 → 正常。
   查询有、副本无 → 订阅路径问题（EOI/缺号/重连）。
   两者都无 → 订单未创建或不在该账户/团队作用域。

4. EOI 前「漏单」为什么是伪命题
   EOI 是副本提交点；之前副本本来就不完整，
   「少了几行」是预期状态，不是故障。

5. CXLREQ 是什么 / SLA 内与超时后的动作
   撤单请求在途。SLA 内等待，不重复发；
   超时后先查 S 平面健康，再升级 broker/EMSX desk。

6. 为什么超时先查 S 健康
   最终状态可能因缺号没收到；先 resync 能排除「没收到」，
   避免把订阅问题误判成 broker 不响应。

7. 共同四步
   编号 → 层 → 状态 → 断点。

8. 为什么先改代码/先重发是错的
   根因未定位时改代码会在错误层打补丁；
   重发可能产生重复订单/路由，掩盖真实问题。
```

一句话总结：**先证明缺哪一层，再决定等、查、修、升级。**

---

## 知识点 1：上线前检查清单

### 时序图 / 流程图 / 逻辑链

```text
上线前逐项打勾（任一不满足就不算可上线）：
	订阅面
	□ EOI 之前禁止交易校验（ready 门禁）
	□ 心跳缺失能触发冻结（或有明确的替代检测）
	□ 缺号 → degraded + resync，且 resync 真的执行
	□ 重连 → 清缓存/水位 → 重新订阅 → 等 EOI

	合并面
	□ Update 的「缺席」不当空
	□ 0 值照写（WORKING/remain/isManual/dayFill）
	□ Delete 留墓碑，迟到 Update 不复活
	□ 按 API_SEQ_NUM 去重，且水位只升不降

	命令面
	□ 意图账本先写后发
	□ EMSX_REQUEST_SEQ 先持久化再发送
	□ 504 → NEEDS_REVIEW 冻结，不自动重发
	□ 入口幂等键 + 在途拒绝
	□ 重启后 restore 只升不降

	状态面
	□ 状态归一化保留未知值原文
	□ 有损映射（EXPIRED→CANCELLED）有原始值可追溯
	□ 门禁矩阵与 broker 能力一致

	可观测面
	□ gap_count / resync_count / degraded_seconds 有指标
	□ EOI 耗时、在途意图年龄有告警
	□ 审计能串起 correlation_id / REF_ID / 业务键
```

### 输入代码

```python
PRE_LAUNCH = {
    "eoi_gate": check_eoi_gate(),
    "heartbeat_watchdog": check_heartbeat_watchdog(),
    "resync_awaited": check_resync_awaited(),
    "zero_preserved": check_zero_merge(),
    "tombstone": check_delete_tombstone(),
    "seq_dedup": check_seq_dedup(),
    "ledger_before_send": check_ledger_order(),
    "seq_persist_before_send": check_seq_persist_order(),
}
assert all(PRE_LAUNCH.values()), PRE_LAUNCH
```

### 输出结果

```text
全部 True → 可进入上线评审
任一 False → 记录为 P0/P1，不得用「先上线再说」跳过
```

### 解释（5W1H + 关联）

- **What**：上线前的五面检查：订阅、合并、命令、状态、可观测。
- **Why**：这些问题只在异常路径暴露，上线后修复成本高。
- **Who**：开发自检 + 评审复核。
- **When**：每次上线/大改前。
- **Where**：PR 描述、发布清单。
- **How**：逐项打勾，False 必须带任务卡。

**关联**：第 2–7 轮全部结论。

【自测重点】上线检查不是“功能跑通”，是“异常路径有兜底”。

---

## 知识点 2：故障时检查清单

### 时序图 / 流程图 / 逻辑链

```text
故障处置顺序（不可跳步）：
	① 冻结：停止新单、停止自动重试
	② 定位编号：订单 / 路由 / 命令 / 日志
	③ 定位层：R 回执 / S 推送 / 客户端缓存
	④ 查就绪：EOI 到了吗？degraded 吗？
	⑤ 查序号：有没有跳号 / 水位回退？
	⑥ 查状态：值合法吗？在途多久？
	⑦ 交叉验证：查询快照 vs 副本
	⑧ 决策：等待 / 升级 / resync / 人工裁决
	⑨ 记录时间线
```

### 输入代码

```python
def incident_runbook(symptom):
    freeze()
    key = locate_key(symptom)
    layer = locate_layer(symptom)
    if not replica.ready or replica.degraded:
        return "先恢复副本，再判断业务"
    if seq_gap_detected():
        return "resync"
    if state_in_flight_too_long(key):
        return "查 S 健康 → 升级"
    return "等待 / 人工裁决"
```

### 输出结果

```text
副本不可信 → 先恢复副本，不讨论个别订单
副本可信 → 按状态与 SLA 决策
```

### 解释（5W1H + 关联）

- **What**：故障时的九步处置。
- **Why**：跳步会把副本问题误判成业务问题。
- **Who**：值班人员。
- **When**：任何生产异常。
- **Where**：runbook / 值班手册。
- **How**：冻结优先，副本优先，再业务。

**关联**：第 5 轮断点表、第 9 轮案例。

【自测重点】先冻结、先修副本，再讨论单笔业务。

---

## 知识点 3：修复后检查清单

### 时序图 / 流程图 / 逻辑链

```text
修复完成的四个证据：
	① 复现：原场景能稳定复现（修复前）
	② 修复：最小改动，边界清晰
	③ 正向断言：该发生的发生了
	④ 反向断言：不该发生的没发生

再加：
	⑤ 回归：相邻路径没有被改坏
	⑥ 演练：断网/重启/重复投递至少跑一个
```

### 输入代码

```python
def fix_done(pr):
    return all([
        pr.has_repro(),
        pr.has_positive_assertion(),
        pr.has_reverse_assertion(),
        pr.regression_passed(),
        pr.runbook_updated(),
    ])
```

### 输出结果

```text
五项全 True 才算修复完成；缺一项就是「看起来修了」。
```

### 解释（5W1H + 关联）

- **What**：修复后的验收标准。
- **Why**：没有反向断言的修复，容易引入新的过度行为。
- **Who**：提交者与评审者。
- **When**：每个修复 PR。
- **Where**：PR 描述、测试。
- **How**：复现 → 修复 → 正反断言 → 回归 → 演练。

**关联**：第 6 轮知识点 4。

【自测重点】修复完成需要反向断言与回归，不是“测试绿了”。

---

## 知识点 4：下一步行动项

### 时序图 / 流程图 / 逻辑链

```text
按「先止血、再补账、后增强」排序：

第一优先（P0，单独 PR，先合）：
	A1 resync 回调 await/调度
	A2 API_SEQ_NUM 水位单调
	A3 route 合并保留 0

第二优先（P1，可合并为一个批次）：
	B1 序号发送前持久化
	B2 直接 route 端点 504 冻结
	B3 Delete 墓碑 + 禁止 UPDATE 缺失即插入
	B4 INIT_PAINT 只在 EOI 置真
	B5 事件级按 seq 去重

第三优先（P2，观测与韧性）：
	C1 心跳看门狗
	C2 gap/resync/degraded 指标与告警
	C3 resync 退避与重试上限
	C4 未知状态值告警与原文保留
```

### 输入代码

```python
ACTION_ITEMS = [
    ("A1", "P0", "await resync coroutine", "subscriptions.py:952"),
    ("A2", "P0", "monotonic API_SEQ_NUM", "subscriptions.py:925"),
    ("A3", "P0", "preserve zero in merge", "subscriptions.py:468"),
    ("B1", "P1", "persist seq before send", "request_handler.py:507"),
    ("B2", "P1", "freeze on 504", "orders_crud.py:184"),
    ("B3", "P1", "tombstone deleted keys", "subscriptions.py:497"),
    ("B4", "P1", "EOI-only ready", "adapter.py:231"),
    ("B5", "P1", "dedup by seq", "subscriptions.py:305"),
]
```

### 输出结果

```text
A1–A3 先合；每项带生产形态测试。
B1–B5 随后；C1–C4 排入观测迭代。
```

### 解释（5W1H + 关联）

- **What**：行动项清单与顺序。
- **Why**：P0 影响交易判断，必须先修；P2 不阻塞正确性。
- **Who**：后端维护者。
- **When**：下一批迭代。
- **Where**：`specs/` 任务卡或 issue。
- **How**：一卡一缺口，证据到行，验收可执行。

**关联**：第 6 轮 P0/P1、第 7 轮恢复演练。

【自测重点】先修 P0 的三处；每项都必须带生产形态的测试。

---

## 知识点 5：节奏与责任

### 时序图 / 流程图 / 逻辑链

```text
时间轴：
	本周：A1–A3（P0）
	下周：B1–B5（P1）
	随后：C1–C4（P2）+ 一次恢复演练

每项的责任链：
	发现者 → 写卡（现象/证据/触发/后果）
	维护者 → 修复 + 测试
	评审者 → 看反向断言与回归
	值班 → 更新 runbook
```

### 输入代码

```python
CADENCE = {
    "P0": "本周内，单独 PR，先合",
    "P1": "下一批，按模块合并",
    "P2": "观测迭代，不阻塞交付",
}
```

### 输出结果

```text
每个行动项都有负责人、截止时间、验收证据。
```

### 解释（5W1H + 关联）

- **What**：行动项的节奏与责任。
- **Why**：没有节奏的清单只是愿望。
- **Who**：团队。
- **When**：每周复盘。
- **Where**：任务看板。
- **How**：按 P0/P1/P2 排期，逐项关闭。

**关联**：第 6 轮知识点 6（任务卡）。

【自测重点】行动项必须有负责人、截止时间、验收证据。

---

## 自测重点卡片

```text
① 上线前五面：订阅、合并、命令、状态、可观测。
② 故障九步：冻结 → 编号 → 层 → 就绪 → 序号 → 状态 → 交叉验证 → 决策 → 记录。
③ 副本不可信时，先恢复副本，不讨论单笔业务。
④ 修复完成：复现 + 正向断言 + 反向断言 + 回归 + 演练。
⑤ 行动项顺序：A1–A3（P0）→ B1–B5（P1）→ C1–C4（P2）。
⑥ 每项一卡：现象/证据/触发/后果/修复/验收/回滚。
```

---

## 本轮自测

1. 上线前检查有哪五个面？各举一项必查内容。
2. 故障处置的前三步是什么？为什么不能先查单笔订单？
3. 副本不可信时，为什么先恢复副本而不是先处理业务？
4. 修复完成的五个证据是什么？反向断言举例说明。
5. A1–A3 分别修什么？为什么它们是 P0？
6. B1–B5 分别修什么？哪一项与重启防重直接相关？
7. C1–C4 为什么排 P2？举两项说明。
8. 一张行动项卡必须包含哪些字段？谁来关闭它？

> 本轮只问这一次。答不出或答错，下一轮开头会详细解答。至此十轮主线完成；下一轮可进入「自由问答 / 按你的真实故障复盘」。

---

# 历史版（旧稿，保留）

> 以下第 1–3 轮是重启前的草稿，保留作历史记录，不再作为当前教学进度。

## 历史版轮次索引

| 轮次 | 主题 | 状态 |
|---|---|---|
| 第 1 轮 | 两条通道与一个副本：R/S 平面、五个编号、EOI、请求三结果 | 已讲（旧稿） |
| 第 2 轮 | 冲突与恢复：重复/乱序/缺号、墓碑、INIT_PAINT 竞争、重连门禁 | 已讲（旧稿） |
| 第 3 轮 | 命令侧对账与幂等：EMSX_REQUEST_SEQ、REF_ID、UNKNOWN、意图账本 | 已讲（旧稿） |

---

# 第 1 轮：两条通道与一个副本

## 本轮问题清单（学习前）

先带着这八个问题读，不必现在作答：

1. 为什么 `RouteEx` 响应成功，不代表路由已经在工作？
2. 为什么订阅事件不能靠 `CorrelationID` 归属到某次下单？
3. 为什么 `Update` 里 `WORKING = 0` 必须覆盖本地值？
4. 为什么 `API_SEQ_NUM` 缺号时不能「继续用旧副本」？
5. 为什么客户端超时不能直接重发？
6. 为什么重连后不能拿旧 `API_SEQ_NUM` 和新 session 比较？
7. 为什么 `EMSX_ROUTE_ID` 不能单独作为路由主键？
8. 为什么 EOI 是「副本提交点」，而不是「订阅开始」？

---

## 1. 一句话总纲

**EMSX 不是「一个查询接口」，而是两条独立通道：**

```text
一条「命令通道」：你告诉 EMSX 要做什么
一条「状态通道」：EMSX 持续告诉你现在是什么状态
```

把这两条通道混在一起理解，是绝大多数困惑的来源。先把它们分开，后面所有概念都会各归其位。

---

## 2. 先认识五个词

### 2.1 Session：电话线

`Session` 是你和 Bloomberg 之间的一条连接。

- 连上之后，你才能发请求、收订阅。
- 断线重连会创建「新的一条线」。
- 很多「重连后状态不对」的问题，根因都是把新旧两条线当成同一条。

### 2.2 Service：券商柜台

`Service` 是这条线上开放的一项能力。EMSX 的服务名是：

```text
//blp/emapisvc       生产
//blp/emapisvc_beta  UAT
```

只有打开服务之后，你才能创建 EMSX 请求或订阅。

### 2.3 Request：一条指令

`Request` 是你主动发出去的一条指令，例如：

```text
CreateOrder        创建订单
RouteEx            把订单路由到券商
ModifyOrderEx      改单
CancelOrderEx      撤单
```

它像「打电话给券商下单」。

### 2.4 Subscription：一块实时看板

`Subscription` 是 EMSX 持续推给你的状态流。

EMSX 只支持两种订阅：

```text
/order   订单看板
/route   路由看板
```

而且**只能订整个 blotter，不能只订某一笔订单**。

它像「券商给你装了一块实时看板，显示你所有订单和路由的当前状态」。

### 2.5 Event / Message / Element：信封、信、行

一次推送不是「一个字段」，而是分层的：

```text
Event（一次收件批次）
  └─ Message（一条消息，例如「订单 4116181 更新了」）
       └─ Element（一个字段，例如 EMSX_STATUS = WORKING）
```

理解这个层级，才能看懂代码里为什么先遍历 event，再遍历 message，再取 element。

---

## 3. 为什么必须有两套机制

假设只有命令通道：

```text
你：下单
券商：收到
你：现在成交了吗？
券商：……
你：现在成交了吗？
券商：……
```

你只能不停轮询，既慢又容易漏状态。

假设只有状态通道：

```text
你能看到所有订单，但没法下单、改单、撤单。
```

所以 EMSX 的设计是：

```text
命令走 R 通道（Request/Response）
状态走 S 通道（Subscription）
```

这就是它的**设计意图**：命令和状态分离。

---

## 4. R 平面：命令通道

### 4.1 一次请求的完整生命周期

```text
   创建 Request
        │
        ▼
   sendRequest(correlationId = C1)
        │
        ├──────────────▶ PARTIAL_RESPONSE × N
        │                       │
        │                       ▼
        │                 RESPONSE（最终一封）
        │
        ├──────────────▶ ErrorInfo（明确拒绝）
        │
        └──────────────▶ 客户端等待超时
                              │
                              ▼
                         UNKNOWN（结果未知）
```

逐项解释：

- **PARTIAL_RESPONSE**：结果太大，分几封信寄。你把它们都收下，等最后一封。
- **RESPONSE**：这次请求的最终回执。
- **ErrorInfo**：券商明确拒绝，里面带 `ERROR_CODE` 和 `ERROR_MESSAGE`。
- **客户端等待超时**：你没等到回执。注意，这不等于券商没执行。

### 4.2 响应到底意味着什么

这是最重要的一句话：

> **响应只表示「受理结果」，不表示「订单当前状态」。**

例如 `RouteEx` 成功响应里会给你：

```text
EMSX_SEQUENCE = 4116181
EMSX_ROUTE_ID = 7
```

这是**身份编号**，告诉你「路由建出来了，它是谁」。
但路由现在是 `SENT`、`WORKING` 还是 `FILLED`，**不在响应里**，而在 S 通道里。

### 4.3 两种「超时」不是一回事

```text
服务端 TIMEOUT：
    券商说「你的请求在队列里放太久，我没执行。」
    → 明确失败，通常可以安全重试。

客户端 TIMEOUT：
    你等不及了，主动放弃等待。
    → 结果未知，券商可能已经执行。
    → 绝不能盲目重发。
```

这是生产系统里最容易出错的地方之一。很多「重复下单」事故，都是把「客户端超时」当成了「失败」。

### 4.4 CorrelationID 是什么

`CorrelationID` 是你在请求信封上写的编号。

```text
你 ──[请求 #C1]──▶ EMSX
你 ◀──[响应 #C1]── EMSX      ✅ 对得上：这是 C1 的回执
```

它只回答一个问题：

> **「这条响应，是我哪一次请求的？」**

它**不回答**：

> 「这笔订单是谁创建的？」
> 「这条订阅事件属于哪次下单请求？」

原因很简单：

```text
终端 ──[CreateOrder]──▶ EMSX
你   ◀──[订阅事件, CID=98]── EMSX
```

订阅事件带的是**订阅自己的 CID**（比如 98 或 99），不是某次下单请求的 CID。
所以 CorrelationID 是「信封号」，不是「业务号」。

---

## 5. S 平面：状态通道

### 5.1 订阅的生命周期

```text
        subscribe(/order 或 /route)
                    │
                    ▼
        ┌───────────────────────┐
        │ SubscriptionStarted   │
        └───────────┬───────────┘
                    │
                    ▼
        ┌───────────────────────┐
        │ INIT_PAINT(4) × N     │  逐笔快照
        └───────────┬───────────┘
                    │
                    ▼
        ┌───────────────────────┐
        │ End of Initial Paint  │  ← 副本提交点
        │ (11)                  │
        └───────────┬───────────┘
                    │
                    ▼
        ┌───────────────────────┐
        │ New(6) / Update(7) /  │
        │ Delete(8)             │
        │ + Heartbeat(1) 每秒   │
        └───────────────────────┘
```

### 5.2 四种业务事件

EMSX 用 C.R.U.D. 模型描述 blotter：

```text
C（Create）：New(6)
    新订单/新路由出现。可能是终端建的、FIX 建的、API 建的。

R（Read）：Initial Paint(4)
    订阅刚开始时，把当前 blotter 里的每一笔都推一遍。
    这是一次「全量快照」。

U（Update）：Update(7)
    某笔订单/路由的字段变了。

D（Delete）：Delete(8)
    这笔订单/路由滚出 blotter 了。
    注意：这是「状态更新」，不是「历史被删除」。
```

另外两条控制消息：

```text
Heartbeat(1)：每秒一次，只表示「我还活着」。
End of Initial Paint(11)：初始快照发完了。
```

### 5.3 为什么 EOI 是关键

在 EOI 之前：

```text
你收到了一些订单，但你不知道还有没有；
你的本地副本只是「半成品」。
```

在 EOI 之后：

```text
你的本地副本 = EMSX 在那个瞬间的完整状态。
```

所以：

> **EOI 是副本的「提交点」。在此之前，副本不能用于交易决策。**

这就是为什么「启动就绪」应该以 EOI 为准，而不是「缓存里已经有几笔订单」。

### 5.4 Update 的语义：缺席 ≠ 变空

文档说 Update 只包含**动态字段**（会变化的字段）。

这意味着：

```text
消息里出现的字段   = 该字段的当前值（包括 0、空字符串）
消息里没出现的字段 = 本次不更新，保留你本地的值
```

举例：

```text
Update 消息：
    EMSX_STATUS = FILLED
    EMSX_WORKING = 0

正确处理：
    status  ← FILLED
    working ← 0        ← 0 是合法值，必须覆盖

错误处理：
    「0 我当成没填，保留原来的 500」
    → 你会一直显示还有 500 股在工作，实际上已经全部成交。
```

这就是为什么「按字段是否存在来合并」是协议语义，而不是代码风格。

### 5.5 消息不保证有序

文档提供 `API_SEQ_NUM`，并明确说它用于：

```text
排序
发现缺口
```

这反过来告诉我们：

> **你不能假设消息按顺序到达。**

`API_SEQ_NUM` 是这条订阅流的「日志行号」：

```text
第 1 条、第 2 条、第 3 条……
```

它有三个重要属性：

```text
① 从 1 开始
② 每条事件递增
③ 是 session 级的：重连后重新开始
```

### 5.6 两个平面之间也不保证先后

R 和 S 是两条独立通道。

```text
RouteEx 的响应，可能先到；
路由的 New(6)，也可能先到。
两种都合法。
```

所以：

```text
响应成功 ≠ 看板已经更新
看板已出现 ≠ 你这次请求成功（可能是终端下的单）
```

---

## 6. 五个编号，五种用途

这是最容易混的地方。用一张表钉死：

| 编号 | 类比 | 作用域 | 谁生成 | 用途 |
|---|---|---|---|---|
| `CorrelationID` | 快递单号 | 单次请求 / 单条订阅 | 客户端 | 响应↔请求、事件↔订阅 |
| `EMSX_SEQUENCE` | 订单号 | 订单（blotter 内唯一） | EMSX | 订单的身份 |
| `EMSX_ROUTE_ID` | 子单号 | **父订单内唯一** | EMSX | 路由身份的一半 |
| `API_SEQ_NUM` | 日志行号 | 单条订阅流（session 内） | EMSX | 排序、发现缺口 |
| `EMSX_REQUEST_SEQ` | 指令序号 | 【待确认】 | 客户端 | 命令防重 |
| `EMSX_ROUTE_REF_ID` / `EMSX_ORD_REF_ID` | 你自己贴的便签 | 路由 / 订单 | 客户端 | 幂等、早期事件归属 |

三个必须记住的组合：

```text
订单身份   = EMSX_SEQUENCE

路由身份   = EMSX_SEQUENCE + EMSX_ROUTE_ID
             （单用 routeId 会碰撞）

成交身份   = EMSX_SEQUENCE + EMSX_ROUTE_ID + EMSX_FILL_ID
```

再强调一次：

```text
CorrelationID 不是订单号。
API_SEQ_NUM   不是订单号。
EMSX_REQUEST_SEQ 也不是订单号。
```

---

## 7. 正确的心智模型：你在维护一个副本

把 EMSX 想成一个远程数据库，你本地有一份副本。

```text
   EMSX blotter（源）
        │
        │  ① 全量快照：INIT_PAINT(4)
        │  ② 提交点：EOI(11)
        ▼
   本地副本
        │
        │  ③ 增量：New(6) / Update(7) / Delete(8)
        │  ④ 日志号：API_SEQ_NUM
        ▼
   可信条件：EOI 之后 + 没有缺号
```

副本维护的五条规则：

```text
规则 1：EOI 之前，副本是「半成品」，不能用于决策。
规则 2：增量必须按 API_SEQ_NUM 应用。
规则 3：发现缺号，副本立即标记「不可信」，停止应用，重新全量。
规则 4：Update 按字段是否存在合并；0 是合法值。
规则 5：Delete 写墓碑；不要让迟到的旧消息把已删实体「复活」。
```

### 收到一条订阅消息时，应该怎么想

```text
收到订阅消息
    │
    ├─ EVENT_STATUS = 1  ──▶ 心跳：只更新「最近存活时间」
    │
    ├─ EVENT_STATUS = 11 ──▶ EOI：副本标记为「可信」
    │
    ├─ EVENT_STATUS = 8  ──▶ 删除：写墓碑（key + 序号）
    │
    └─ EVENT_STATUS = 4/6/7
             │
             ▼
       检查 API_SEQ_NUM
             │
             ├─ = 上次 + 1  ──▶ 正常应用
             ├─ ≤ 上次      ──▶ 重复/迟到：丢弃并记异常
             └─ > 上次 + 1  ──▶ 缺号：停止应用，标记降级，重新订阅
```

这张判断树，就是订阅侧的全部核心逻辑。

---

## 8. 请求侧的正确心智：三种结果

任何一条命令，最终只会落入三种结果之一：

```text
命令发出
   │
   ├─ 收到 RESPONSE ─────────────▶ ACCEPTED
   │                               （已受理，拿到身份编号）
   │
   ├─ 收到 ErrorInfo ────────────▶ REJECTED
   │   或服务端 TIMEOUT             （明确未执行）
   │   或授权失败
   │
   └─ 客户端等待超时 ────────────▶ UNKNOWN
                                    （可能执行了，也可能没有）
```

### UNKNOWN 怎么收敛

不能靠「再发一次」，要靠**副本 + 引用键**：

```text
UNKNOWN
   │
   ▼
用 REF_ID 查本地副本
   │
   ├─ 找到 ──▶ 其实成功了 ──▶ ACCEPTED
   │
   └─ 找不到 ──▶ 保持 MANUAL_REVIEW
                  （人工核对，不自动重发）
```

这就是 `EMSX_ROUTE_REF_ID` / `EMSX_ORD_REF_ID` 存在的意义：

```text
发送前：你给这笔请求贴一个自己的便签号
        ref = "proposal-42" 或 "route-20261109-001"

响应丢了：你还能在副本里按便签号找到它
```

没有便签号，响应一丢，你就只能靠「ticker + 方向 + 数量 + 时间窗」去猜，可靠性差很多。

---

## 9. 两个平面如何配合：一笔路由的完整时间线

### 9.1 正常情况

```text
时间 ─────────────────────────────────────────────────▶

R 平面：  RouteEx 发出 ──▶ 响应 Route(seq=4116181, routeId=7)
                                   │
                                   │ 只表示「已受理」
                                   ▼
S 平面：              New(6) key=4116181.7 ──▶ Update(7) WORKING
                              │
                              └─ 状态权威在这里

注意：New(6) 可能先于响应到达；两者都合法。
```

### 9.2 订阅先到、响应后到

```text
t0  R: RouteEx 发出
t1  S: New(6) 先到          ← 看板已经能看到路由
t2  R: 响应到达             ← 拿到 routeId
```

这**不是冲突**。看板本来就该先反映状态；响应只是补上「这次请求的身份编号」。

### 9.3 订阅先到、响应丢了

```text
t0  R: RouteEx 发出
t1  S: New(6) 先到
t2  R: 客户端等待超时 → UNKNOWN
t3  用 ref 查副本 → 命中 → 判为 ACCEPTED
```

如果没有 ref：

```text
t3  无法确认这笔路由是不是我发的
t4  只能人工核对
```

### 9.4 CreateOrder 的早期事件

```text
你发 CreateOrder
        │
        ├─ S: New(6) 可能先到（带 EMSX_SEQUENCE）
        └─ R: 响应后到（也带 EMSX_SEQUENCE）
```

这里的归属键是：

```text
请求侧：EMSX_ORDER_REF_ID
订阅侧：EMSX_ORD_REF_ID
```

CorrelationID 在这里**帮不上忙**，因为订阅事件带的是订阅 CID。

---

## 10. 断线重连：为什么要「清零重建」

```text
   断线
    │
    ▼
旧副本标记 stale（可看，不可用于下单判断）
    │
    ▼
重连 → 新 Session → 新订阅
    │
    ▼
INIT_PAINT ... EOI
    │
    ▼
新副本就绪 → 替换旧副本
```

三个要点：

```text
① Session 是重连单位。
② API_SEQ_NUM 是 session 级的，重连后重新开始。
③ 旧副本不能和新副本「接着合并」，必须等新 EOI 后整体替换。
```

为什么不能接着用旧序号：

```text
旧 session：... 98, 99, 100
断线
新 session：1, 2, 3 ...
```

拿 100 去和新 session 的 1 比较，没有意义。

---

## 11. 八个常见误区

| # | 错误认知 | 正确认知 | 为什么 |
|---|---|---|---|
| 1 | 响应成功 = 订单已经在工作 | 响应只表示受理；状态看 S | R 是命令通道，不是状态通道 |
| 2 | 订阅事件带 CorrelationID，所以能对上我的请求 | 带的是订阅 CID，不是请求 CID | CID 是信封号，不是业务号 |
| 3 | Update 里没出现的字段 = 变成空了 | 缺席 = 不更新；出现 0 = 真的是 0 | Update 是动态字段的部分快照 |
| 4 | 消息按顺序到达 | 不保证；用 `API_SEQ_NUM` 排序/发现缺口 | 文档提供序号正是为了让你自己保证顺序 |
| 5 | 超时 = 失败，可以重发 | 客户端超时 = 未知；先对账，不能盲目重发 | 券商可能已经执行 |
| 6 | 重连后可以接着用旧副本/旧序号 | 新 session 新日志；等 EOI 重建 | `API_SEQ_NUM` 是 session 级的 |
| 7 | Delete 是删历史 | 是「滚出 blotter」的状态；需要就留墓碑 | 文档明确说按状态更新处理 |
| 8 | 订阅可以只订一笔订单 | 只能订整个 blotter | 文档明确说没有更低粒度 |

---

## 12. 一页纸总结

```text
┌────────────────────────────────────────────────────────┐
│ R 平面（命令总线）                                     │
│   Request ──▶ RESPONSE / ErrorInfo / UNKNOWN           │
│   响应 = 受理结果，不是状态                             │
│   幂等：EMSX_REQUEST_SEQ + REF_ID                      │
├────────────────────────────────────────────────────────┤
│ S 平面（复制日志）                                     │
│   PAINT(4) ──▶ EOI(11) ──▶ 6/7/8 + 心跳(1)             │
│   顺序/缺口：API_SEQ_NUM                                │
│   可信：EOI 之后且无缺口                                │
│   Update：字段出现才覆盖；0 是合法值                    │
├────────────────────────────────────────────────────────┤
│ 身份键                                                  │
│   订单：EMSX_SEQUENCE                                   │
│   路由：EMSX_SEQUENCE + EMSX_ROUTE_ID                   │
│   成交：上面两个 + EMSX_FILL_ID                         │
├────────────────────────────────────────────────────────┤
│ 对账                                                    │
│   UNKNOWN ──▶ 用 REF_ID 查副本 ──▶ ACCEPTED / 人工      │
└────────────────────────────────────────────────────────┘
```

### 记忆口诀

```text
两平面：命令走 R，状态走 S
一提交：EOI 之前不算数
两保序：消息靠 API_SEQ_NUM，跨平面不保序
三结果：受理、拒绝、未知
四身份：CorrelationID 是信封，EMSX_SEQUENCE 是订单，
        route 要复合，API_SEQ_NUM 是日志
```

---

## 本轮答案检查

> 先说明：答错或答不出都很正常，这一轮的目的就是把直觉纠正过来。下面按「判定 + 需要补的关键点」给出。

| 题号 | 你的答案 | 判定 | 一句话纠正 |
|---|---|---|---|
| 1 | 响应是响应请求，路由工作是状态更新，两者独立 | 方向对，但不完整 | 响应只是「受理回执」；状态由 S 平面独立推送 |
| 2 | 不知道 | 未答 | 订阅 CID 是通道号，不是请求号；事件可能来自终端 |
| 3 | 不知道 | 未答 | Update 是字段当前值快照，0 是合法业务值 |
| 4 | 不知道 | 未答 | 缺号 = 账本缺页，副本永久不可信 |
| 5 | 不知道 | 未答 | 客户端超时 = 结果未知，可能已执行 |
| 6 | 重连后信息可能变化，无法比较 | 方向对，根因不准 | 根本原因是 `API_SEQ_NUM` 以 session 为作用域 |
| 7 | 不知道 | 未答 | route id 只在父订单内唯一，必须复合 |
| 8 | EOI 是所有订阅信息发送完毕才出现 | 事实对，但没说到「提交点」 | EOI 之前副本是半成品，之后才是完整快照 |

### 逐题订正

**第 1 题：为什么 `RouteEx` 响应成功，不代表路由已经在工作？**

你的方向是对的：响应和状态是两回事。再补三点：

```text
① R 平面只回答「命令是否被受理」。
   响应里的 EMSX_SEQUENCE / EMSX_ROUTE_ID 是身份分配，不是状态。

② 路由状态由 S 平面 blotter 事件驱动。
   R 和 S 是两条独立通道，不保证谁先到。

③ 即使受理成功，路由后续也可能被拒绝、撤销、部分成交。
   这些变化只会出现在 S 平面。
```

一句话：**响应是「收件回执」，不是「物流轨迹」。**

**第 2 题：为什么订阅事件不能靠 `CorrelationID` 归属到某次下单？**

```text
订阅的 CorrelationID 是「订阅级信封号」（例如 98 / 99），
不是某次下单请求的 CorrelationID。

事件可能来自终端、FIX、其他 API 用户，
这些来源根本没有你的请求 CID。

正确归属方式：
    业务键：EMSX_SEQUENCE / (EMSX_SEQUENCE, EMSX_ROUTE_ID)
    或你自己写的：EMSX_ORD_REF_ID / EMSX_ROUTE_REF_ID
```

一句话：**CID 认「哪条通道」，业务键认「哪笔单」。**

**第 3 题：为什么 `Update` 里 `WORKING = 0` 必须覆盖本地值？**

```text
Update 是「动态字段的当前值快照」，不是「只列出变化字段的 diff」。

字段出现   = 当前值（包括 0）
字段缺席   = 本次不更新

WORKING = 0 是合法且关键的业务值：
    表示没有剩余在工作数量（可能全部成交或撤销）。

如果把 0 当成「没填」而保留旧值：
    本地副本会虚构出根本不存在的在途数量，
    导致超发、误判、风控错误。
```

一句话：**0 不是「空」，0 是「零」。**

**第 4 题：为什么 `API_SEQ_NUM` 缺号时不能「继续用旧副本」？**

```text
API_SEQ_NUM 是订阅流的日志行号。
缺号 = 你漏了一条事件。

Update 只带动态字段，Delete 是独立事件；
漏掉的事件无法从后续事件「补出来」，
后续事件不会重发历史。

继续用旧副本 = 带着一个永久性空洞做交易决策，
可能漏掉撤单、成交、状态变更。

正确动作：
    标记副本不可信 → 停止应用
    → 重新订阅 / 全量 INIT_PAINT
    → 等 EOI → 整体替换
```

一句话：**缺号不是「慢一点」，是「账本缺页」。**

**第 5 题：为什么客户端超时不能直接重发？**

```text
客户端超时只表示「你没等到回执」，
不表示「券商没执行」。

请求可能已经到达并被执行，
重发会造成重复下单 / 重复路由。

正确动作：
    用 REF_ID 或业务键查副本 / 查订单；
    无法确认就冻结，人工核对。

注意区分：
    服务端 in-queue TIMEOUT = 明确拒绝（未执行）
    客户端 Event.TIMEOUT    = 结果未知
```

一句话：**超时是「结果未知」，不是「失败」。**

**第 6 题：为什么重连后不能拿旧 `API_SEQ_NUM` 和新 session 比较？**

你的方向对，但根因不是「信息可能变化」，而是「序号的作用域」：

```text
API_SEQ_NUM 是 session 级的。
新 session 从 1 重新开始。

旧 100 和新 1 属于两本不同的账，
比较没有意义。

正确动作：
    旧副本标记 stale
    → 新订阅
    → 等新 EOI
    → 整体替换
```

一句话：**换了一本账本，行号不能接着编。**

**第 7 题：为什么 `EMSX_ROUTE_ID` 不能单独作为路由主键？**

```text
EMSX_ROUTE_ID 只在父订单内唯一。
不同订单可以有相同的 route id。

路由唯一键 = (EMSX_SEQUENCE, EMSX_ROUTE_ID)。

单用 route id 会把不同订单的路由合并 / 覆盖，
造成状态串单。
```

一句话：**route id 是「门牌号」，不是「全城唯一地址」；要带上「小区」（order sequence）。**

**第 8 题：为什么 EOI 是「副本提交点」，而不是「订阅开始」？**

你答的「EOI 是所有订阅信息发送完毕才出现」是事实，但还没说到「为什么是提交点」：

```text
订阅开始只建立通道。
INIT_PAINT 是一条条快照，期间副本是「半成品」，
你不知道还有没有。

EOI 标记初始快照结束：
    此刻本地副本 = EMSX 在该瞬间的完整状态，
    可以作为一致快照使用。

EOI 之前不能用于交易决策；
EOI 之后才进入「可信 + 增量」阶段。
```

一句话：**EOI 是「快照拍完的快门」，不是「相机开机」。**

---

## 学完自测（问题清单）

合上本文，用自己的话回答：

1. 为什么 `RouteEx` 响应成功，不代表路由已经在工作？
2. 为什么订阅事件不能靠 `CorrelationID` 归属到某次下单？
3. 为什么 `Update` 里 `WORKING = 0` 必须覆盖本地值？
4. 为什么 `API_SEQ_NUM` 缺号时不能「继续用旧副本」？
5. 为什么客户端超时不能直接重发？
6. 为什么重连后不能拿旧 `API_SEQ_NUM` 和新 session 比较？
7. 为什么 `EMSX_ROUTE_ID` 不能单独作为路由主键？
8. 为什么 EOI 是「副本提交点」，而不是「订阅开始」？

附加题（下一轮会用到）：

9. 如果一条 `Delete(8)` 之后又收到一条迟到的 `Update(7)`，本地副本会发生什么？应该怎么防？
10. 如果 `INIT_PAINT(4)` 在一条更新的 `Update(7)` 之后才到，应该覆盖还是丢弃？判断依据是什么？

---

## 下一轮预告

下一轮从「副本」进入「冲突与恢复」：

```text
① 迟到消息、乱序消息、重复消息分别怎么处理
② 删除墓碑与「复活」问题
③ INIT_PAINT 与增量事件竞争时，谁赢
④ 断线重连期间的「旧快照可见、不可交易」怎么落地
⑤ API_SEQ_NUM 的作用域待确认项：按订阅流还是按 session
```

仍然只讲认知，不落代码。

---

# 第 2 轮：冲突与恢复

## 本轮问题清单（学习前）

1. 一条 `Delete(8)` 之后又收到迟到的 `Update(7)`，本地副本会发生什么？怎么防？
2. `INIT_PAINT(4)` 在一条更新的 `Update(7)` 之后才到，应该覆盖还是丢弃？判断依据是什么？
3. 重复消息（同一个 `API_SEQ_NUM`）应该怎么识别和处理？
4. 乱序消息（seq 先大后小）为什么不能「先应用大的，再应用小的」？
5. 缺号后为什么不能等「下一条 Update」自动修复？
6. 断线重连期间，旧快照为什么可以「看」，但不能「用于下单判断」？
7. `API_SEQ_NUM` 是「每条订阅流各自计数」还是「整个 session 共用一个计数器」？这个未确认项会带来哪两种实现分支？
8. `INIT_PAINT` 期间收到一个未知实体的 `Update(7)`，应该怎么处理？

---

## 0. 上一轮自测的 6 个薄弱点

上一轮有 5 题没有答出、2 题方向对但根因不准。先把结论压缩成 6 句，本轮会反复用到：

```text
【自测重点 1】归属靠业务键，不靠 CorrelationID。
【自测重点 2】Update 里出现的 0 是「值」，不是「空」。
【自测重点 3】缺号 = 账本缺页，副本立即不可信。
【自测重点 4】客户端超时 = 结果未知，不能直接重发。
【自测重点 5】路由主键 = EMSX_SEQUENCE + EMSX_ROUTE_ID。
【自测重点 6】EOI 之前是半成品，EOI 之后才是完整快照。
```

本轮所有异常处理，都是这 6 句的延伸。

---

## 1. 先把订阅流想成一本账

上一轮说「你在维护一个副本」。这一轮把副本拆开：

```text
本地副本 = 一份快照 + 一本增量日志
```

- **快照**：`INIT_PAINT(4)` 一条条写出来的初始状态。
- **日志**：`New(6)` / `Update(7)` / `Delete(8)` 按顺序追加。
- **日志行号**：`API_SEQ_NUM`。

```text
账本
  行号 1:  New(6)     订单 A 出现
  行号 2:  Update(7)  订单 A 状态 WORKING
  行号 3:  Delete(8)  订单 A 滚出 blotter
  行号 4:  Update(7)  订单 B 状态 FILLED
```

副本维护的核心不是「收到就改」，而是：

> **按行号顺序应用，缺一行都不能装作没缺。**

【自测重点 3】缺号不是「晚一点到」，而是「账本缺页」。

---

## 2. 重复消息：同一个行号出现两次

### 2.1 识别

```text
上一次成功应用的 API_SEQ_NUM = watermark

收到新消息：
    seq == watermark        → 重复
    seq <  watermark        → 迟到/重复
    seq == watermark + 1    → 正常
    seq >  watermark + 1    → 缺号
```

### 2.2 处理

```text
seq <= watermark：
    丢弃，不重复应用。
    记一条 debug/审计日志即可。
```

为什么可以安全丢弃？因为副本已经应用过同一行号的事件。重复应用同一个 `Update(7)` 通常幂等，但重复应用 `New(6)` / `Delete(8)` 可能产生副作用（比如重复广播、重复写审计），所以统一在入口丢弃更稳。

### 2.3 异常情况：同号不同内容

```text
同一个 API_SEQ_NUM，两次内容不同：
    → 这不是「重复」，是「日志损坏 / 实现异常」。
    → 不要猜哪个对；标记副本 degraded，触发全量重同步。
```

【自测重点】去重靠 `API_SEQ_NUM`，不靠业务键。  
一笔订单可以有很多条 `Update(7)`，业务键相同不代表消息重复。

---

## 3. 乱序消息：seq 先大后小

### 3.1 为什么不能「先应用大的，再应用小的」

假设日志顺序是：

```text
seq 4:  Update(7)  A  status=WORKING, working=500
seq 5:  Update(7)  A  status=FILLED,  working=0
```

如果按到达顺序，先收到 5，再收到 4：

```text
先应用 5：status=FILLED,  working=0
再应用 4：status=WORKING, working=500   ← 旧值覆盖新值
最终：    status=WORKING, working=500   ← 错
```

正确结果应该是：

```text
先应用 4：status=WORKING, working=500
再应用 5：status=FILLED,  working=0
最终：    status=FILLED,  working=0     ← 对
```

【自测重点 2】这里再次出现 `0`：`working=0` 是合法值，必须覆盖。

### 3.2 两种处理策略

```text
策略 A：缓冲等待（buffer）
    收到 seq > watermark + 1：
        先放进 pending 缓冲，不应用；
        等缺失的 seq 到达后，按顺序 drain。
    优点：网络轻微乱序时不触发重同步。
    缺点：需要缓冲上限和超时；交易状态不宜等太久。

策略 B：立即重同步（resync）
    收到 seq > watermark + 1：
        立即标记 degraded，停止应用，重新订阅/全量。
    优点：简单、安全。
    缺点：网络抖动时可能频繁重同步。
```

生产建议：

```text
交易状态：优先「短缓冲 + 超时即重同步」。
    缓冲窗口例如 1–2 秒或 N 条；超过就 resync。
    不要无限等，因为「等」的代价是拿着旧状态做决策。
```

### 3.3 缓冲的边界

```text
pending 缓冲必须有上限：
    条数上限（例如 100 条）
    时间上限（例如 2 秒）

超过任一上限：
    丢弃缓冲，标记 degraded，resync。
```

【自测重点】乱序处理的目标不是「把消息排好」，而是「保证副本最终按日志顺序应用」。排不好就重同步，不要硬撑。

---

## 4. 缺号：为什么不能等「下一条 Update」自动修复

### 4.1 两个具体例子

**例子 A：漏掉一条 `Delete(8)`**

```text
日志：
    seq 10: Delete(8) 订单 A
    seq 11: Update(7) 订单 B

你漏了 10，只收到 11。
如果你继续应用 11：
    订单 A 永远留在你的副本里。
    后续事件可能再也不提 A。
结果：幽灵订单，永久存在。
```

**例子 B：漏掉一条状态更新**

```text
日志：
    seq 20: Update(7) 订单 A status=FILLED
    seq 21: Update(7) 订单 A price=101.5

你漏了 20，只收到 21。
如果你继续应用 21：
    A 的 price 更新了，但 status 仍然是 WORKING。
结果：状态永久停在 WORKING，不会自愈。
```

### 4.2 为什么后续事件补不回来

因为 `Update(7)` 是**动态字段的部分快照**，不是「完整状态」，也不是「diff 列表」。

```text
后续事件只告诉你「它这次变了什么」，
不会告诉你「你上次漏了什么」。
```

所以缺号的正确处理只有一条：

```text
标记副本不可信（DEGRADED）
    → 停止应用增量
    → 重新订阅 / 全量 INIT_PAINT
    → 等 EOI
    → 整体替换副本
```

【自测重点 3】缺号 = 账本缺页；唯一安全的修复是重新拿一份完整账本。

---

## 5. 删除与墓碑：防止「复活」

### 5.1 `Delete(8)` 是什么

文档把 `Delete(8)` 描述为「滚出 blotter 的状态更新」，不是「历史被删除」。

所以本地可以有两种建模：

```text
建模 A：从字典删除
    orders.pop(key)
    优点：内存干净。
    缺点：迟到的 Update(7) 会把实体重新插回来 → 复活。

建模 B：写墓碑（tombstone）
    orders[key] 保留，但标记 deleted_at_seq
    优点：可以拒绝迟到的旧事件；可审计。
    缺点：需要清理策略。
```

### 5.2 墓碑怎么防复活

```text
收到 Delete(8) 实体 A，seq=10：
    写墓碑：A = { deleted_at_seq: 10 }

之后收到迟到的 Update(7) 实体 A，seq=9：
    9 <= 10  → 这条更新发生在删除之前，丢弃。
    不要重新插入 A。

之后收到 Update(7) 实体 A，seq=11：
    11 > 10  → 删除之后还有更新，这是异常。
    不要静默复活；标记异常，人工核对或 resync。
```

### 5.3 墓碑的清理

`API_SEQ_NUM` 是 session 级的，所以墓碑也应该是 session 级的：

```text
断线重连 / 新 session：
    旧墓碑不再可比，随旧副本一起清掉。
```

【自测重点】删除不是「从内存抹掉」，而是「记下它何时被删」，这样迟到的旧消息才伤不到你。

---

## 6. `INIT_PAINT` 与增量事件竞争

这是本轮最容易讲错、也最值得慢慢讲的一节。

### 6.1 先明确 `INIT_PAINT(4)` 的语义

文档事实：

```text
订阅开始时，EMSX 为 blotter 里的每一笔订单/路由发一条 Initial Paint 事件。
Initial Paint 是一条「全量行」，不是「整个缓存重置」。
End of Initial Paint(11) 表示初始快照发完了。
```

所以：

```text
每一条 INIT_PAINT(4) = 某一个实体的完整当前行
EOI(11)             = 所有实体的初始行都发完了
```

这就是上一轮说的「EOI 是提交点」。

### 6.2 竞争场景

```text
场景 1：Update(7) 先到，实体还没被 paint
场景 2：paint 先到，Update(7) 后到
场景 3：Update(7) 先到，paint 后到（同一实体）
场景 4：paint 期间来了 New(6)（快照之后新建的实体）
```

### 6.3 判断依据：序号，不是事件类型

【自测重点】不要用「谁是 paint、谁是 update」来决定谁覆盖谁；用 `API_SEQ_NUM` 决定应用顺序。

```text
小序号先应用，大序号后应用。
paint 也是一条日志事件，只是它携带的是「整行」。
```

如果 paint 的 seq 比 update 小：

```text
先 paint（整行），后 update（部分字段）
→ 结果 = paint 的完整状态 + update 的新值
```

如果 paint 的 seq 比 update 大：

```text
先 update（部分字段），后 paint（整行）
→ 结果 = paint 的完整状态（它已经包含了 update 的效果）
```

两种顺序都不会错，前提是**按 seq 应用**。  
如果按到达顺序应用，就会出现「迟到的 paint 覆盖新 update」或「旧的 update 覆盖新 paint」。

### 6.4 推荐实现：EOI 前暂存，EOI 时提交

如果担心 paint 是否带 `API_SEQ_NUM`（文档把 `API_SEQ_NUM` 列为订阅消息必备元素，但具体到 paint 事件仍建议 UAT 验证），可以用更稳的「暂存」模式：

```text
订阅开始：
    建立 staging 副本（不对外可见）

收到 INIT_PAINT(4)：
    写入 staging 的「完整行区」

收到 New(6) / Update(7) / Delete(8)：
    不直接改可见副本；
    按实体放进 pending 队列，保留 seq。

收到 EOI(11)：
    对每个实体：
        先放 paint 行（如果有）
        再按 seq 顺序应用 pending 事件
    提交 staging → 可见副本
    标记 READY

EOI 之后：
    正常按 seq 应用增量。
```

这样做的本质是：

> **在快照没有拍完之前，不对外承诺任何状态。**

### 6.5 未知实体的 `Update(7)` 怎么处理

```text
收到 Update(7)，但实体既不在 paint 区，也不在可见副本：
    不要直接插入一条「部分行」。
    放进 pending，等 paint 或 EOI。

到 EOI 时仍然没有 paint：
    如果它是 New(6) → 正常，快照之后新建的实体，可以插入。
    如果它是 Update(7) → 异常，说明你缺了它的创建/快照；
                        标记异常，人工核对或 resync。
```

【自测重点】`New(6)` 可以创建实体；`Update(7)` 只能更新已存在的实体。  
`Update(7)` 遇到未知实体，默认是「我缺了前置事件」，不是「凭空创建」。

---

## 7. 断线重连：旧快照「可看不可交易」

### 7.1 副本状态机

```text
┌──────────────┐
│ DISCONNECTED │
└──────┬───────┘
       │ connect()
       ▼
┌──────────────┐
│  CONNECTING  │
└──────┬───────┘
       │ 订阅成功
       ▼
┌──────────────┐
│  PAINTING    │  ← INIT_PAINT 期间，副本是半成品
└──────┬───────┘
       │ EOI
       ▼
┌──────────────┐
│    READY     │  ← 可用于交易判断
└──────┬───────┘
       │ 缺号 / 订阅失败 / 心跳丢失
       ▼
┌──────────────┐
│  DEGRADED    │  ← 可看，不可交易
└──────┬───────┘
       │ resync()
       ▼
┌──────────────┐
│  RESYNCING   │
└──────┬───────┘
       │ 新 EOI
       ▼
     READY
```

### 7.2 读与写分开门禁

```text
读（展示订单/路由）：
    READY / DEGRADED 都可以返回；
    DEGRADED 时带 stale=true 或 data_age 标记。

写（下单/改单/撤单/路由）：
    只有 READY 允许；
    PAINTING / DEGRADED / RESYNCING 一律拒绝或转人工。
```

为什么读可以放宽：

```text
旧快照仍然有参考价值：
    「我上次看到它是什么状态」
但它不能回答：
    「它现在能不能改/撤/再路由」
```

【自测重点 6】旧快照可以「看」，不能「用于下单判断」。  
判断依据不是数据看起来新不新，而是副本状态机是否 `READY`。

### 7.3 重连时不要做的事

```text
不要拿旧 API_SEQ_NUM 和新 session 比较。
不要把旧副本和新 paint 逐字段合并。
不要在 EOI 之前把新副本标记为 READY。
不要因为「缓存里已经有几笔订单」就推断 paint 完成。
```

---

## 8. `API_SEQ_NUM` 的作用域：一个必须确认的假设

### 8.1 文档说了什么

文档事实：

```text
API_SEQ_NUM：
    从 1 开始；
    每条事件递增；
    用于保证顺序、发现缺口；
    是 session 级的，每个 session 重置。
```

文档没有明确说：

```text
它是「每条订阅流各自一个计数器」，
还是「整个 session 共用一个计数器」。
```

### 8.2 两种假设，两种实现

**假设 A：每条订阅流各自计数**

```text
order 流：1, 2, 3, 4 ...
route 流：1, 2, 3, 4 ...

→ 两条流各维护一个 watermark。
→ 缺口检测按流独立。
→ 当前实现如果按两条流分别记 watermark，与这个假设一致。
```

**假设 B：整个 session 共用一个计数器**

```text
order 流：1, 3, 5, 7 ...
route 流：2, 4, 6, 8 ...

→ 必须维护一个 session 级 watermark。
→ 只看 order 流会出现「1 → 3」的假缺口，
   因为 2 在 route 流里。
→ 按流分别检测缺口会误报。
```

### 8.3 怎么验证

UAT 实验：

```text
同时订阅 order 和 route，打印每条消息的：
    (stream, API_SEQ_NUM, EVENT_STATUS, EMSX_SEQUENCE, EMSX_ROUTE_ID)

观察：
    两条流是否各自从 1 开始、独立递增？
    还是交错共享一个递增序列？
    某个流的序号跳跃，是否恰好由另一条流补上？
```

### 8.4 在确认之前怎么处理

```text
保守做法：
    两条流各记 watermark；
    不跨流比较序号；
    把「按流独立」标记为待确认假设；
    UAT 验证后再决定是否改成 session 级 watermark。
```

【自测重点】`API_SEQ_NUM` 的作用域未确认之前，不要把两条流的序号混在一起比较。  
这是「文档事实」与「工程假设」的边界，必须显式标注。

---

## 9. 异常处理总表

| 异常 | 判断 | 动作 | 自测重点 |
|---|---|---|---|
| 重复 | `seq <= watermark` | 丢弃，记日志 | 去重靠序号，不靠业务键 |
| 同号不同内容 | 同 seq，内容不同 | 标记 degraded，resync | 这是损坏，不是重复 |
| 乱序 | `seq > watermark + 1` | 短缓冲；超时/超限则 resync | 不能按到达顺序应用 |
| 缺号 | 缓冲超时仍不齐 | 标记 degraded，resync | 缺号 = 账本缺页 |
| 删除后迟到更新 | `update.seq <= delete.seq` | 墓碑拒绝 | 防止实体复活 |
| 删除后更高序号更新 | `update.seq > delete.seq` | 标记异常，人工核对 | 不要静默复活 |
| paint 晚于 update | 按 `API_SEQ_NUM` 排序 | 小序号先应用 | 不看事件类型，看序号 |
| paint 期间未知实体 | `Update(7)` 无前置 | 暂存；EOI 后仍无 paint 则标记异常 | `Update` 不创建实体 |
| 重连 | 新 session | 旧副本 stale，重建 | 序号 session 级 |

---

## 10. 自测重点卡片

```text
① 归属靠业务键，不靠 CorrelationID。
② Update 里出现的 0 是「值」，不是「空」。
③ 缺号 = 账本缺页，副本立即不可信。
④ 客户端超时 = 结果未知，不能直接重发。
⑤ 路由主键 = EMSX_SEQUENCE + EMSX_ROUTE_ID。
⑥ EOI 之前是半成品，EOI 之后才是完整快照。
⑦ 乱序不能按到达顺序应用；按 API_SEQ_NUM 排。
⑧ 删除写墓碑；Update 不创建未知实体。
```

---

## 11. 学完自测（本轮只考一次）

1. 一条 `Delete(8)` 之后又收到迟到的 `Update(7)`，本地副本会发生什么？墓碑怎么防？
2. `INIT_PAINT(4)` 在一条更新的 `Update(7)` 之后才到，应该覆盖还是丢弃？判断依据是什么？
3. 重复消息（同一个 `API_SEQ_NUM`）应该怎么识别和处理？
4. 乱序消息（seq 先大后小）为什么不能「先应用大的，再应用小的」？
5. 缺号后为什么不能等「下一条 Update」自动修复？
6. 断线重连期间，旧快照为什么可以「看」，但不能「用于下单判断」？
7. `API_SEQ_NUM` 的作用域未确认，会带来哪两种实现分支？
8. `INIT_PAINT` 期间收到一个未知实体的 `Update(7)`，应该怎么处理？

> 答题规则：本轮只问这一次。答不出或答错，下一轮开头会详细解答，然后直接推进到第 3 轮，不反复考。

---

## 下一轮预告

第 3 轮从「订阅副本」转向「命令侧的对账与幂等」：

```text
① EMSX_REQUEST_SEQ 到底解决什么问题，作用域待确认在哪
② EMSX_ROUTE_REF_ID / EMSX_ORD_REF_ID 怎么写、怎么查、怎么回收
③ 客户端超时后，如何用副本 + 引用键把 UNKNOWN 收敛成 ACCEPTED / REJECTED
④ 重复提交的三种来源：用户重试、网络重发、进程重启
⑤ 为什么「先写本地意图账本，再发命令」是幂等的前提
```

---

# 第 3 轮：命令侧的对账与幂等

## 本轮清单

1. `EMSX_REQUEST_SEQ` 到底能证明什么、不能证明什么？
2. `EMSX_ROUTE_REF_ID` / `EMSX_ORD_REF_ID` 分别在哪一侧、怎么用？
3. 客户端超时后，如何把 UNKNOWN 收敛成 ACCEPTED / REJECTED？
4. 重复提交有哪三种来源？各自该由哪一层防？
5. 为什么「先写本地意图账本，再发命令」是幂等的前提？

---

## 上一轮自测总结+解释

第 2 轮 8 题按「答不出」处理。先给结论表，再逐题展开。

| 题号 | 一句话答案 |
|---|---|
| 1 | 直接删会被迟到的 `Update` 复活；墓碑用 `deleted_at_seq` 拒绝旧事件 |
| 2 | 按 `API_SEQ_NUM` 排，不看事件类型；paint 也是日志事件 |
| 3 | `seq <= watermark` 丢弃；同号不同内容是损坏，转 resync |
| 4 | 先应用 5 再应用 4 会让旧值覆盖新值；按 seq 排或重同步 |
| 5 | 漏 `Delete` 会留幽灵单，漏 `Update` 会永久停在旧状态；后续事件不重放历史 |
| 6 | 旧快照是历史视图，可读不可写；写操作要求 `READY` |
| 7 | 按流独立 vs session 共用；前者两个 watermark，后者一个 |
| 8 | 暂存到 paint/EOI；`New(6)` 可创建，`Update(7)` 不可创建 |

### 1. `Delete(8)` 之后收到迟到的 `Update(7)`

```text
如果直接从字典删除：
    Delete A @ seq 10 → orders.pop(A)
    迟到 Update A @ seq 9 → 代码找不到 A，于是「插入新行」
    → A 复活了。

如果写墓碑：
    Delete A @ seq 10 → A = { deleted_at_seq: 10 }
    迟到 Update A @ seq 9 → 9 <= 10 → 丢弃
    → A 不复活。

如果迟到 Update A @ seq 11：
    11 > 10 → 删除后还有更新，这是异常。
    不要静默复活；标记异常，人工核对或 resync。
```

关键：墓碑记录的是「删除发生在日志的第几行」，不是「删除时间」。  
`API_SEQ_NUM` 是 session 级的，所以墓碑也随 session 清理。

### 2. `INIT_PAINT(4)` 晚于 `Update(7)` 到达

判断依据是 `API_SEQ_NUM`，不是事件类型。

```text
paint seq < update seq：
    先 paint（整行），后 update（部分字段）
    → 最终 = paint 的完整状态 + update 的新值

paint seq > update seq：
    先 update（部分字段），后 paint（整行）
    → 最终 = paint 的完整状态（它已经包含 update 的效果）

按到达顺序应用：
    update 先到、paint 后到 → 迟到的 paint 会覆盖新 update → 错
```

如果 paint 事件是否带 `API_SEQ_NUM` 尚未确认，用「EOI 前暂存」：  
paint 写 staging，增量放 pending，EOI 时按 seq 合并，再一次性提交。

### 3. 重复消息

```text
seq == watermark        → 重复，丢弃
seq <  watermark        → 迟到/重复，丢弃
同 seq、不同内容        → 不是重复，是日志损坏
                          → 标记 degraded，resync
```

去重靠 `API_SEQ_NUM`，不靠业务键。  
一笔订单可以有很多条 `Update(7)`，业务键相同不代表消息重复。

### 4. 乱序消息

```text
日志顺序：seq 4 = WORKING/500，seq 5 = FILLED/0

先应用 5，再应用 4：
    status=WORKING, working=500   ← 旧值覆盖新值，错

先应用 4，再应用 5：
    status=FILLED, working=0      ← 对
```

乱序处理的目标不是「把消息排好」，而是「保证副本按日志顺序应用」。  
短缓冲 + 超时/超限即 resync；不要无限等。

### 5. 缺号

```text
漏 Delete(8)：
    订单 A 永远留在副本里 → 幽灵订单。

漏 Update(7) status=FILLED：
    A 的后续 price 更新照常应用，
    但 status 永远停在 WORKING → 不会自愈。
```

因为 `Update(7)` 是动态字段的部分快照，后续事件不会重放历史。  
缺号 = 账本缺页；唯一安全的修复是重新拿一份完整账本（resync）。

### 6. 断线重连

```text
旧快照 = 历史视图。
    可以展示，但必须带 stale 标记；
    不能用于下单/改单/撤单判断。

写操作门禁：
    只有 READY 允许；
    PAINTING / DEGRADED / RESYNCING 一律拒绝或转人工。
```

状态机：`DISCONNECTED → CONNECTING → PAINTING → READY → DEGRADED → RESYNCING → READY`。

### 7. `API_SEQ_NUM` 的作用域

```text
假设 A：每条订阅流各自计数
    order: 1,2,3...
    route: 1,2,3...
    → 两个 watermark，按流检测缺口。

假设 B：整个 session 共用一个计数器
    order: 1,3,5...
    route: 2,4,6...
    → 一个 session 级 watermark；
      按流检测缺口会误报。
```

确认方法：UAT 同时订阅两条流，打印 `(stream, API_SEQ_NUM)`，看是否交错共享。  
确认前：两条流各记 watermark，不跨流比较。

### 8. `INIT_PAINT` 期间未知实体的 `Update(7)`

```text
Update(7) 遇到未知实体：
    不要直接插入「部分行」；
    放进 pending，等 paint 或 EOI。

到 EOI 仍无 paint：
    如果它是 New(6) → 正常，快照之后新建的实体，可以插入。
    如果它是 Update(7) → 异常，说明缺了创建/快照；
                        标记异常，人工核对或 resync。
```

`New(6)` 可以创建实体；`Update(7)` 只能更新已存在的实体。

> 第 2 轮小结：按日志顺序应用；缺页就重同步；删除要留墓碑；EOI 前不承诺状态。

---

## 知识点 1：`EMSX_REQUEST_SEQ` 的真实边界

### 时序图

```text
客户端                          EMSX
  │                              │
  │  seq = next_request_seq()    │
  │  request.set(                │
  │    "EMSX_REQUEST_SEQ", seq)  │
  │ ───────────────────────────▶ │
  │                              │
  │ ◀─────────────────────────── │
  │    RESPONSE / ErrorInfo      │
  │                              │
  ├─ 成功且无 Error：            │
  │     persist(seq)             │
  │     watermark = seq          │
  │                              │
  └─ 超时 / 结果未知：            │
       不 persist                 │
       watermark 仍是旧值          │
```

### 输入代码

以下是与本仓库 `route_order` 同构的示意代码（不是原样文件）：

```python
# 1. 内存自增：1, 2, 3 ...
seq = self._next_request_seq()
request.set("EMSX_REQUEST_SEQ", seq)

# 2. 发送；可能抛 HTTPException(504, outcome="unknown")
response = self._send_request(request)

# 3. 只有「响应无 Error」才持久化
if response_ok(response):
    await self._persist_seq(seq)
```

### 输出结果

```text
第 1 次：seq=1 → 成功 → watermark=1
第 2 次：seq=2 → 超时 → 不持久化，watermark 仍为 1
进程重启：restore(1) → 下一次 next_request_seq() = 2
```

注意最后一行：**超时那次的 `seq=2` 没有被持久化，重启后会被重新使用。**

### 解释（5W1H）

- **What**：`EMSX_REQUEST_SEQ` 是客户端在请求里带的一个整数序号。  
  [文档事实] Bloomberg 文档正文没有解释它的语义；它只出现在示例代码里，绝大多数被注释掉，且不在元素表与字段元数据中。
- **Why**：本仓库把它当作「命令的单调序号」，用于故障期间避免重复请求。  
  [文档事实] 这个用途只记在本仓库 029 交付报告，不在 `docs/api`。
- **Who**：客户端生成并持久化；服务端是否按它去重、去重窗口多长，均未确认。  
  [待确认假设] 不能把「带了这个字段」等同于「服务端一定幂等」。
- **When**：本仓库目前只在 `route_order` 调用 `_next_request_seq()`；  
  [代码事实] `CreateOrder`、改单、撤单路径没有使用它。
- **Where**：请求侧字段；订阅侧没有它。  
  [文档事实] 它不在 `emsx-field-metadata.json`，也没有类型/作用域/生命周期说明。
- **How**：内存自增 → 请求携带 → 成功后才写 watermark → 启动时只升不降地恢复。  
  [代码事实] `restore_request_seq` 只在 `last_seq > current` 时赋值。

### 这张图最重要的一句话

> **`EMSX_REQUEST_SEQ` 能证明「这是我发出的第 N 条命令」，不能证明「服务端只执行了一次」。**

要证明后者，需要厂商确认服务端去重语义，或者靠本地意图账本 + 订阅副本对账。

---

## 知识点 2：`REF_ID` 的两侧与三种用途

### 时序图

```text
请求侧                                 订阅侧
─────────────────────────────────────────────────────────
EMSX_ORDER_REF_ID   ─── 创建订单 ───▶  EMSX_ORD_REF_ID
EMSX_ROUTE_REF_ID   ─── 路由/改路由 ─▶  EMSX_ROUTE_REF_ID

说明：
  · 订单：请求侧叫 EMSX_ORDER_REF_ID，订阅侧叫 EMSX_ORD_REF_ID
  · 路由：两侧都叫 EMSX_ROUTE_REF_ID
  · 「两侧值相同」是待确认假设，不是文档保证
```

### 输入代码

```python
# 发送路由时写入自己的引用键（示意）
request.set("EMSX_ROUTE_REF_ID", "route-20261110-0001")

# 订阅侧读回（示意）
ref = ""
if msg.hasElement("EMSX_ROUTE_REF_ID"):
    ref = msg.getElementAsString("EMSX_ROUTE_REF_ID")
```

### 输出结果

```text
订阅事件：
    EMSX_SEQUENCE      = 4116181
    EMSX_ROUTE_ID      = 7
    EMSX_ROUTE_REF_ID  = "route-20261110-0001"
```

如果服务端回显了同一个值，你就可以用这个字符串把「我发的命令」和「看板上的路由」关联起来。

### 解释（5W1H）

- **What**：`REF_ID` 是客户端给订单/路由贴的「自己的便签号」。  
  [文档事实] `EMSX_ROUTE_REF_ID` 的元素表描述是「client 自己设置的 route 标识」。
- **Why**：订阅事件只带订阅 CID，不能靠 `CorrelationID` 归属到某次下单；  
  `REF_ID` 是跨「请求侧」与「订阅侧」的业务便签。
- **Who**：客户端写入；服务端是否回显、是否要求唯一，未确认。  
  [待确认假设] `EMSX_ORDER_REF_ID` 与 `EMSX_ORD_REF_ID` 是否同值，文档没有说明。
- **When**：创建/路由时写入；订阅每次事件读回；对账时按它查本地索引。
- **Where**：
  - 订单：请求侧 `EMSX_ORDER_REF_ID`，订阅侧 `EMSX_ORD_REF_ID`；
  - 路由：两侧 `EMSX_ROUTE_REF_ID`；
  - [文档事实] 两者 `max_length` 都是 15；AIM 用户不可用。
- **How**：发送前生成并落本地；订阅侧读回后建立 `ref → business key` 索引；  
  UNKNOWN 时用 ref 查副本，而不是猜。

### 两个必须标注的坑

```text
坑 1：文档对 EMSX_ROUTE_REF_ID 有两处不一致的描述。
    一处说「client 自己设置的标识」；
    另一处只说「在 request/response 服务中叫这个名字」。
    → 「用 REF_ID 对账」目前是工程假设，需 UAT 验证。

坑 2：成功响应不保证携带 REF_ID。
    CreateOrder / RouteEx 的成功分支只读 EMSX_SEQUENCE、EMSX_ROUTE_ID、MESSAGE。
    → REF_ID 更可能只在订阅事件里出现，需从订阅副本取。
```

---

## 知识点 3：UNKNOWN 的收敛链

### 时序图

```text
命令发出
   │
   ├─ RESPONSE ───────────────▶ ACCEPTED
   │                             （拿到 EMSX_SEQUENCE / EMSX_ROUTE_ID）
   │
   ├─ ErrorInfo ──────────────▶ REJECTED
   ├─ 服务端 TIMEOUT ─────────▶ REJECTED（明确未执行）
   │
   └─ 客户端 Event.TIMEOUT ───▶ UNKNOWN
                                  │
                                  ▼
                        用 correlation_id 找本地意图记录
                                  │
                                  ▼
                        用 REF_ID / 业务键查订阅副本
                                  │
                     ┌────────────┼────────────┐
                     │            │            │
                   找到          确认没有      查不到/不确定
                     │            │            │
                     ▼            ▼            ▼
                 ACCEPTED      REJECTED    NEEDS_REVIEW
```

### 输入代码

```python
try:
    result = await bloomberg.route_order(route_req)
except HTTPException as exc:
    if exc.status_code == 504:
        # 结果未知：冻结，不重发
        proposal["status"] = "NEEDS_REVIEW"
        await persist_result(proposal_id, status="NEEDS_REVIEW")
        audit_result(correlation_id, "unknown")
        return SubmissionResult(
            proposal_id=proposal_id,
            outcome="NEEDS_REVIEW",
            detail=str(exc.detail),
        )
    # 明确失败：回退，可重试
    proposal["status"] = "PENDING_CONFIRM"
    audit_result(correlation_id, "fail")
    raise
```

### 输出结果

```text
proposal.status = NEEDS_REVIEW
audit.result    = unknown

允许：resolve（人工核对后确认成交/未成交）
禁止：再次调用 route_order
```

### 解释（5W1H）

- **What**：把「客户端没等到回执」当成一个独立状态，而不是失败。
- **Why**：请求可能已经到达并执行；直接重发会重复下单/重复路由。
- **Who**：`submission_service` 持有状态机；router 只做审计关联；UI 展示待核对。
- **When**：`Event.TIMEOUT`、连接中断、响应丢失、504。
- **Where**：服务层（状态机 + 持久化），不是路由层。
- **How**：冻结 `NEEDS_REVIEW` → 持久化 → 用 `REF_ID`/业务键查副本 → 人工 resolve。

### 对账链的现实边界

```text
可以做的：
    correlation_id → 本地意图记录
    REF_ID         → 订阅副本（如果服务端回显）
    业务键          → 订阅副本 / GetFills（文档有 OrderId/RouteId 过滤）

不能假设的：
    · 没有文档证明「按 REF_ID 查询订单」的官方接口；
    · 没有文档证明请求侧 REF_ID 与订阅侧值一定相同；
    · orders_crud 的 504 路径只 audit 后 re-raise，
      与 submission_service 的冻结策略不一致。
```

---

## 知识点 4：重复提交的三种来源

### 逻辑链

```text
重复提交
   │
   ├─ 用户重试
   │     → 状态机守卫：CONFIRMING / NEEDS_REVIEW / 非 PENDING_CONFIRM
   │
   ├─ 网络重发
   │     → 需要幂等键 / 服务端去重
   │     → correlation_id 每次新建，不是去重键
   │
   └─ 进程重启
         → 需要持久化意图 + 序号水位
         → watermark 只升不降，但「超时未持久化」会留缺口
```

### 输入代码

```python
# 用户重试守卫（示意，对应 submission_service 的状态检查）
if status == "CONFIRMING":
    return BLOCKED(409, "already being confirmed")
if status == "NEEDS_REVIEW":
    return BLOCKED(409, "needs manual review — use resolve endpoint")
if status != "PENDING_CONFIRM":
    return BLOCKED(400, f"status '{status}' not PENDING_CONFIRM")
```

### 输出结果

```text
第一次点击确认 → CONFIRMING → 成功 → SUBMITTED
第二次点击确认 → 409 already being confirmed
结果未知后再次点击 → 409 needs manual review — use resolve endpoint
```

### 解释（5W1H）

- **What**：重复提交有三个来源，不是一个来源。
- **Why**：三种来源发生在不同层，单一守卫覆盖不了全部。
- **Who**：
  - 用户重试：`submission_service` 状态机；
  - 网络重发：需要幂等键/去重表（当前缺失）；
  - 进程重启：watermark + 意图账本。
- **When**：用户重复点击、客户端超时重发、进程崩溃重启。
- **Where**：service 层（状态）、repository 层（水位）、transport 层（correlation）。
- **How**：状态守卫 + 显式幂等键 + 发送前落意图；三者缺一不可。

### 当前实现的三个事实

```text
[代码事实] 用户重试有显式 409 守卫。
[代码事实] submission_service / orders_crud 都没有 idempotency key 或 dedup 表。
[代码事实] 网络重发与进程重启目前只靠「序号单调 + 状态机」间接兜底，
           是否足够未验证。
```

---

## 知识点 5：意图账本（Intent Ledger）

### 逻辑链

```text
1. 生成 correlation_id
2. 写本地意图：PENDING
     correlation_id, ref_id, business_key,
     EMSX_REQUEST_SEQ, payload_hash, created_at
3. 发命令
4. 收结果：
     ├─ 成功 → SUBMITTED + 业务键
     ├─ 明确失败 → PENDING_CONFIRM / REJECTED
     └─ 未知 → NEEDS_REVIEW
5. 对账：用 ref_id / 业务键查订阅副本
6. 收敛：SUBMITTED / REJECTED
```

### 输入代码

```python
correlation_id = uuid4().hex

# 先写意图，再发命令
audit_log(
    "ROUTE_ORDER",
    result="PENDING",
    correlation_id=correlation_id,
    ref_id=route_ref,
    request_seq=seq,
)

try:
    result = await bloomberg.route_order(route_req)
    audit_result(correlation_id, "ok")
except HTTPException as exc:
    if exc.status_code == 504:
        audit_result(correlation_id, "unknown")
    else:
        audit_result(correlation_id, "fail")
    raise
```

### 输出结果

```text
audit 记录：
    correlation_id = "..."
    result         = PENDING → ok / unknown / fail
    ref_id         = "route-20261110-0001"
    request_seq    = 7

重启后：
    能从 PENDING / unknown 记录判断「这条命令可能已经发出」。
```

### 解释（5W1H）

- **What**：发送前写下的本地记录，描述「我打算发什么、用什么键、发到哪」。
- **Why**：崩溃/超时后，内存状态丢失；没有本地记录就无法判断命令是否已发出。
- **Who**：service 层写；repository 持久化；router 只做审计关联。
- **When**：调用 `route_order` 之前，不是成功之后。
- **Where**：本地 DB / 审计日志；按 `correlation_id` 与 `ref_id` 建索引。
- **How**：Write-Ahead：先写 PENDING，再发命令，最后回填 ok/unknown/fail。

### 最小字段集（建议，不是文档规定）

```text
correlation_id     本次请求的本地 ID
ref_id             发给 EMSX 的 REF_ID
business_key       EMSX_SEQUENCE + EMSX_ROUTE_ID（拿到后回填）
EMSX_REQUEST_SEQ   本次命令序号
status             PENDING / SUBMITTED / NEEDS_REVIEW / REJECTED
outcome            ok / unknown / fail
payload_hash       请求关键字段的哈希，防止「同号不同内容」
created_at         本地时间
updated_at         本地时间
```

### 为什么必须在发送前写

```text
发送后写：
    进程在「发送成功、写入前」崩溃
    → 本地没有记录，你不知道命令已经发出
    → 重启后可能重复发送

发送前写：
    进程在「写入后、发送前」崩溃
    → 本地有 PENDING 记录
    → 重启后知道「可能已发」，先对账，不盲目重发
```

---

## 自测重点卡片

```text
① EMSX_REQUEST_SEQ 文档未定义语义；仓库把它当防重序号，
   但只成功后才持久化 → 超时重启会复用。
② 请求侧 EMSX_ORDER_REF_ID ↔ 订阅侧 EMSX_ORD_REF_ID；
   路由两侧都叫 EMSX_ROUTE_REF_ID；值是否一致需 UAT。
③ REF_ID max_length 15；AIM 用户不可用。
④ 客户端超时 = UNKNOWN；冻结 NEEDS_REVIEW；禁止直接重发。
⑤ 对账链：correlation → 本地意图 → REF_ID/业务键 → 订阅副本/GetFills。
⑥ 重复三源：用户重试（状态机）、网络重发（幂等键）、进程重启（持久化水位+意图）。
⑦ 意图账本必须在发送前写，不能成功后才写。
⑧ 504 处置两层不一致：submission_service 冻结，orders_crud 只 audit 后 re-raise。
```

---

## 本轮自测

1. `EMSX_REQUEST_SEQ` 在 Bloomberg 文档里被定义了吗？它现在能证明什么、不能证明什么？
2. 为什么 `_persist_seq` 放在「响应无 Error」之后，会导致超时重启后序号复用？画一下时序。
3. 请求侧 `EMSX_ORDER_REF_ID` 和订阅侧 `EMSX_ORD_REF_ID` 是什么关系？文档确认它们同值吗？
4. `EMSX_ROUTE_REF_ID` 的两处文档描述为什么不一致？这对「用 REF_ID 对账」意味着什么？
5. 客户端超时后，正确的状态迁移是什么？为什么不能直接重发？
6. 重复提交的三种来源分别是什么？各自应该由哪一层防？
7. 意图账本最小应该包含哪些字段？为什么必须在发送前写？
8. 当前 `submission_service` 和 `orders_crud` 对 504 的处置有什么不一致？哪个更符合「未知不可重发」？

> 本轮只问这一次。答不出或答错，下一轮开头会详细解答，然后直接推进到第 4 轮，不反复考。

---

## 下一轮预告

第 4 轮从「单条命令」转向「整条执行链的恢复」：

```text
① 一个父订单 + 多条路由 + 多次成交，如何按业务键重建执行树
② 进程重启后，如何从意图账本 + 订阅副本恢复「哪些命令可能已发」
③ 部分成交、撤单竞态、路由替换时，状态机如何收敛
④ 为什么「本地状态」与「EMSX 状态」只能对账，不能假设强一致
⑤ 设计一个最小可验证的对账任务清单（UAT）
```


