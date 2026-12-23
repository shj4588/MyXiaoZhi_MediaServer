# 群晖 DSM 7 安装手册：MyXiaoZhi_MediaServer（Docker Hub 现成镜像，DS920+ 实测口径）

> 面向「群晖 NAS（Intel / AMD x86_64 机型）+ DSM 7 + Container Manager」从零部署
> **MyXiaoZhi_MediaServer v1.7.71**（端口 **8100**）和**落雪音乐 lxserver**（端口 **9527**）。
> 全程**直接拉 Docker Hub 现成镜像**，不需要 SSH 构建、不需要装 Node / Python / ffmpeg，
> NAS 上也没有源码编译过程。
>
> 本文以一台真实在用的 **Synology DS920+** 为参照（设备信息见文末附录），文中界面名称、路径写法都按这台机器核对过。
> 文中的 `<NAS IP>` 是示例占位符（如 `192.168.2.10`），请换成你自己群晖的局域网 IP。
>
> 相关文件：
> - 拉镜像通用 compose（单跑媒体服务）：项目根目录 [`docker-compose.hub.yml`](../docker-compose.hub.yml)
> - 本文配套 compose（媒体服务 + 落雪一体）：[`docker-compose.synology.yml`](docker-compose.synology.yml)
> - 项目总说明 / 接口 / 常见问题：[`../README.md`](../README.md)

---

## 0. 先看全貌

```
┌─ 群晖 DS920+（DSM 7.4.1，Intel Celeron J4125，x86_64）──────────────┐
│  Container Manager（项目 myxiazhi-mediaserver）                      │
│                                                                      │
│  MyXiaoZhi_MediaServer  ← hintcnuie/myxiazhi-mediaserver:1.7.71     │
│                                                 :8100               │
│        │  LX_ADDR=http://lxserver:9527（同项目网络，按服务名互访）   │
│        ▼                                                             │
│  lxserver               ← xcq0607/lxserver:latest   :9527           │
│                                                                      │
│  挂载：/volume1/docker/myxiazhi-mediaserver/files → /app/files       │
│        /volume1/music                             → /music          │
│        /volume1/audiobook                         → /audiobook      │
└──────────────────────────────────────────────────────────────────────┘
        ▲                                   ▲
        │ http://<NAS IP>:8100              │ http://<NAS IP>:9527/admin
        │                                   │
  R1 音箱 / AlphaPi STEM（同一局域网）      浏览器管理落雪
```

| 部件 | 镜像 | 端口 | 作用 |
|---|---|---|---|
| MyXiaoZhi_MediaServer | `hintcnuie/myxiazhi-mediaserver:1.7.71`（`latest` 同镜像） | **8100** | 曲库总出口：本地音乐、在线音乐、网络电台、有声书、播放记录；内置 ffmpeg 给小智设备现转 8bit/24kHz 单声道 |
| 落雪 lxserver | `xcq0607/lxserver:latest` | **9527** | 在线音乐取链通道；不装 = 在线歌播不了，本地曲库 / 有声书 / 电台不受影响 |

**三个最容易踩的坑，先记住：**

1. **镜像按架构自动选层**：Docker Hub 的 `hintcnuie/myxiazhi-mediaserver:1.7.71` / `latest` 是**多架构索引**（`linux/amd64` + `linux/arm64`），
   群晖拉取时会自动取对应架构。本文参照的 DS920+（Intel Celeron J4125）取 `linux/amd64`；ARM64 群晖（如 DS223）取 `linux/arm64`，
   路径/操作一致，只是 CPU 不同；仅 32 位 ARM（armv7）群晖没有现成镜像，要改用源码本地构建。
2. **`files/` 目录必须挂到 `/app/files` 且不能删**：音源配置、在线池、本地标签缓存、电台清单、播放记录、在线书目缓存全在里面，容器重建不丢靠的就是它。
3. **设备填的是群晖的局域网 IP**（`http://<NAS IP>:8100`），不是 `localhost`、也不是 QuickConnect 域名；设备与 NAS 要在同一个网段。

---

## 1. 前置条件

| 项 | 要求 / DS920+ 实际 |
|---|---|
| NAS 机型 | Intel / AMD x86_64 机型（本文参照：**Synology DS920+**，CPU **Intel Celeron J4125 4 核**） |
| 系统版本 | DSM 7.x（本文参照：**DSM 7.4.1-90080 Update 2**） |
| 套件 | 套件中心安装 **Container Manager**（DSM 7.2+ 名称；老的 DSM 7.0/7.1 叫 Docker，界面基本一致） |
| 网络 | NAS 与 R1 音箱 / AlphaPi STEM 在同一局域网；NAS 能访问 Docker Hub（或配了镜像源 / 代理 / 能离线导入） |
| 磁盘 | 镜像压缩约 96 MB，解压后约 386 MB；另留曲库/缓存空间 |
| 管理权限 | 群晖管理员账号（administrators 组） |
| 可选 | 开启 SSH（命令行部署 / 排障用；只用 Container Manager 图形界面也可以全程不碰 SSH） |

> 本文给两种做法：**图形界面（Container Manager 项目）** 为主，**SSH 命令行** 作为等价/排障手段，任选其一即可，不要两边同时建同名容器。

---

## 2. 准备共享文件夹（File Station / 控制面板）

在群晖上准备好下面几个目录（已有 `music` 可复用，不用新建）：

| 共享文件夹 | 用途 | 对应容器内路径 |
|---|---|---|
| `docker` 下的 `myxiazhi-mediaserver/` | 放 compose 文件 + 运行态 `files/` | `/app/files` |
| `docker` 下的 `lxserver/` | 落雪的数据 / 日志 / 缓存 | `/server/data` 等 |
| `music` | 本地音乐库（mp3 / m4a / flac…） | `/music` |
| `audiobook` | 本地有声书库（可选，只放有声书） | `/audiobook` |

**图形操作**：打开 File Station → 选共享文件夹 `docker`（没有的话到「控制面板 → 共享文件夹 → 新增」建一个，所在位置选存储空间 1）→ 在里面新建文件夹 `myxiazhi-mediaserver` 和 `lxserver`；再在 `lxserver` 里建 `data`、`logs`、`cache` 三个子目录。`music`、`audiobook` 按同样方式新建共享文件夹。

**SSH 等价命令**（可选，后面会用到 `sudo`，输入的是管理员账号密码）：

```bash
ssh <管理员账号>@<NAS IP>
sudo -i
mkdir -p /volume1/docker/myxiazhi-mediaserver/files \
         /volume1/docker/lxserver/{data,logs,cache} \
         /volume1/music /volume1/audiobook
df -h        # 确认你的存储空间挂载点是 /volume1 还是 /volume2
```

> ⚠ 路径里的 `/volume1` 是「存储空间 1」的挂载点。多存储池机器请以 `df -h`（或「控制面板 → 共享文件夹」里的位置列）为准；
> File Station 里看到的共享文件夹名，在 SSH 下就是 `/volume1/<共享文件夹名>`。

---

## 3. 获取镜像（Docker Hub 直接拉，不用构建）

群晖要用的镜像就一个（落雪 `xcq0607/lxserver:latest` 三架构都有，顺便一起拉）：

| 镜像 | 标签 | 架构 | 说明 |
|---|---|---|---|
| `hintcnuie/myxiazhi-mediaserver` | `1.7.71`（=`latest`） | `linux/amd64` + `linux/arm64`（多架构索引） | v1.7.71，已内置 ffmpeg 8.0.1（小智 8bit/24k 转码必需）；群晖自动按本机 CPU 取对应层 |
| `xcq0607/lxserver` | `latest` | amd64 / arm64 / armv7 | 落雪取链服务端 |

![Docker Hub 仓库页面：hintcnuie/myxiazhi-mediaserver 已发布 1.7.71 与 latest 两个标签](images/dockerhub-repo.png)

### 方法 A：Container Manager 图形界面下载（推荐新手）

1. 打开 **Container Manager** → 左侧 **注册表**。
2. 搜索框输入 `hintcnuie/myxiazhi-mediaserver` → 选中搜索结果 → 点 **下载**。
3. 标签选择 **`1.7.71`**（想跟最新就选 `latest`，当前两者指向同一个多架构索引；群晖会自动选择本机架构的层）→ 确定。
4. 等它下载完，切到左侧 **映像**，能看到 `hintcnuie/myxiazhi-mediaserver` 占用数百 MB 即成功（x86 约 386 MB）。
5. 同样在注册表里搜 `xcq0607/lxserver` → 下载 `latest`。

> **搜不到 / 下载超时**（群晖直连 Docker Hub 不稳定）：Container Manager → 注册表 → **设置** 里配置注册表镜像 / 代理（不同 DSM 小版本菜单名略有差异），
> 或按下面方法 B / C 走 SSH 或离线导入。国内可用镜像源（可用性会变，实测为准）：`https://docker.m.daocloud.io`、`https://docker.1ms.run`、`https://docker.xuanyuan.me`。

### 方法 B：SSH 命令行拉取

```bash
sudo docker pull hintcnuie/myxiazhi-mediaserver:1.7.71
sudo docker pull xcq0607/lxserver:latest
sudo docker images | grep -E 'myxiazhi|lxserver'
```

### 方法 C：离线导入（NAS 完全连不上外网时）

在一台能联网、且**与群晖同架构**的电脑上（Intel/AMD 群晖用 x86_64 电脑，ARM64 群晖用 arm64 电脑；跨架构时先 `docker pull --platform linux/amd64` 或 `--platform linux/arm64` 再 save）：

```bash
docker pull --platform linux/amd64 hintcnuie/myxiazhi-mediaserver:1.7.71
docker save hintcnuie/myxiazhi-mediaserver:1.7.71 | gzip > myxiazhi-mediaserver-1.7.71-amd64.tar.gz
```

把 `.tar.gz` 上传到群晖任意共享文件夹，然后二选一：

- Container Manager → **映像** → **新增** → **从文件添加** → 选这个 tar.gz → 完成；
- 或 SSH：`sudo docker load -i /volume1/<上传路径>/myxiazhi-mediaserver-1.7.71-amd64.tar.gz`

> Docker Hub 提供 `linux/amd64` + `linux/arm64` 多架构索引；在线 `docker pull` 会自动选层，不会不匹配。
> 但离线 `docker save` 只导出本机当前架构（上例 `--platform linux/amd64` 导出的就是 x86_64 清单），
> 搬到 Intel 群晖（DS920+ 的 J4125 是 x86_64）正好匹配；ARM64 群晖请把 `--platform` 和文件名里的 `amd64` 换成 `arm64`。

---

## 4. 放置 compose 文件

本文配套的一体化 compose 在仓库 [`docs/docker-compose.synology.yml`](docker-compose.synology.yml)，
把它复制/另存为群晖上的：

```
/volume1/docker/myxiazhi-mediaserver/docker-compose.yml
```

**图形方式**：File Station 进入 `docker/myxiazhi-mediaserver` → 上传 `docker-compose.synology.yml` → 右键重命名为 `docker-compose.yml`（或在「文本编辑器」里新建同名文件粘贴下面内容）。

**SSH 方式**：

```bash
cat > /volume1/docker/myxiazhi-mediaserver/docker-compose.yml <<'EOF'
services:
  r1-media:
    image: hintcnuie/myxiazhi-mediaserver:${MS_TAG:-1.7.71}
    container_name: MyXiaoZhi_MediaServer
    restart: unless-stopped
    ports:
      - "8100:8100"
    volumes:
      - /volume1/docker/myxiazhi-mediaserver/files:/app/files
      - /volume1/music:/music
      - /volume1/audiobook:/audiobook
    environment:
      - TZ=Asia/Shanghai
      - MUSIC_DIR=/music
      - ABL_DIR=/audiobook
      - RADIOS_FILE=/app/files/radios.json
      - LX_ADDR=http://lxserver:9527
      - AP_TRANSCODE=auto
      - AP_RATE=24000
      - AP_BITS=8
      - AP_CH=1
    user: "0:0"
    depends_on:
      - lxserver

  lxserver:
    image: xcq0607/lxserver:latest
    container_name: lxserver
    restart: unless-stopped
    ports:
      - "9527:9527"
    volumes:
      - /volume1/docker/lxserver/data:/server/data
      - /volume1/docker/lxserver/logs:/server/logs
      - /volume1/docker/lxserver/cache:/server/cache
    environment:
      - TZ=Asia/Shanghai
EOF
```

**这份 compose 每一项在干什么（按需改这三处就够）：**

| 位置 | 说明 | 什么时候改 |
|---|---|---|
| `image: hintcnuie/myxiazhi-mediaserver:${MS_TAG:-1.7.71}` | 用 Docker Hub 现成镜像，默认标签 `1.7.71`；在 `.env` 里写 `MS_TAG=latest` 可切换 | 升级 / 回滚时 |
| `/volume1/music:/music` | 宿主机音乐目录 → 容器 `/music` | 你的音乐不在 `music` 共享文件夹时 |
| `/volume1/audiobook:/audiobook` | 宿主机有声书目录 → 容器 `/audiobook` | 没有有声书：删掉这行 + `ABL_DIR` 环境变量；路径不同则改左边 |
| `LX_ADDR=http://lxserver:9527` | 落雪地址，两个服务在同一个 compose 项目里，直接用服务名 `lxserver` 互访，**不用查容器 IP** | 落雪已单独部署：改写实际地址（详见 §6.4） |
| `user: "0:0"` | 以 root 跑容器。群晖上 `files/` 常是 root 属主，少了这行 `pool.json` / `my_lx` 等写不进去 | 别删 |
| `AP_RATE=24000` / `AP_BITS=8` / `AP_CH=1` | 小智固件唯一能吃的音频格式（协控 1 字节 = 1 样本），**不要改** | 别动 |

> 只装媒体服务、不用在线音乐：删掉整个 `lxserver:` 服务段、`r1-media` 下的 `depends_on:` 两行和 `LX_ADDR` 这一行，其余照旧（本地曲库 / 有声书 / 电台照常用）。

---

## 5. 建项目并启动

### 方法 A：Container Manager「项目」（图形界面，推荐）

1. Container Manager → 左侧 **项目** → 点 **新增**。
2. 填写：
   - **项目名称**：`myxiazhi-mediaserver`
   - **路径**：点选 `/volume1/docker/myxiazhi-mediaserver`（即刚放了 `docker-compose.yml` 的目录）
   - **来源**：选择 **使用现有 docker-compose.yml**
3. 下一步 → 确认设置摘要（会显示两个服务 + 端口 8100 / 9527）→ **完成**（不用勾「通过 Web Station 设置网页门户」）。
4. 等 1~2 分钟（首次会创建网络、挂载卷、启动容器）。回到 **容器** 页应看到：
   - `MyXiaoZhi_MediaServer` — 运行中，端口 `8100:8100`，几十秒后健康状态变 `healthy`（镜像自带 HEALTHCHECK，30 秒一次访问 `/api/health`）
   - `lxserver` — 运行中，端口 `9527:9527`

### 方法 B：SSH 命令行

```bash
cd /volume1/docker/myxiazhi-mediaserver
sudo docker compose up -d        # DSM 7 Container Manager 自带 compose v2
# 如果提示 compose 命令不存在：试 sudo docker-compose up -d；或直接在 Container Manager「项目」里按方法 A 建
sudo docker ps --filter name=MyXiaoZhi_MediaServer --filter name=lxserver
```

> 如果此前用旧容器名 `r1-music` / `mini-lx` / `R1XiaoZhi_MediaServer` 部署过，会抢 8100 端口：
> 先在 Container Manager 里停掉旧容器（或 `sudo docker stop r1-music mini-lx && sudo docker rm r1-music mini-lx`）。
> 从旧目录迁移时把旧 `files/` 整个复制到 `/volume1/docker/myxiazhi-mediaserver/files` 再启动，配置与播放记录都在。

---

## 6. 首次配置

### 6.1 验证服务活着（2 分钟）

在局域网任意电脑（或群晖 SSH 里 `curl`）执行：

```bash
curl -s http://<NAS IP>:8100/api/health
curl -s http://<NAS IP>:8100/api/ap/selftest
curl -s "http://<NAS IP>:9527/api/music/search?name=晴天&limit=5"
```

`/api/health` 关心的几个字段（v1.7.71 正常长这样，节选）：

| 字段 | 期望 | 含义 |
|---|---|---|
| `ok` / `ver` | `true` / `"1.7.71"` | 服务正常、版本对 |
| `ap.ok` / `ap.ver` / `ap.format` | `true` / `"8.0.1"` / `"pcm_u8/24000/1"` | 容器内 ffmpeg 转码就绪（小智设备用） |
| `lx` | `"http://lxserver:9527"` | 落雪地址已生效（来自 `LX_ADDR`） |
| `media.*` | 全 `true` | 本地 / 在线 / 电台 / 有声书四块开关 |

`/api/ap/selftest` 期望返回 `{"ok":true,"bytes":36000,"expect":36000,"ratio":1,...}` —— 用 ffmpeg 自带正弦波跑完整条 8bit/24k 链路，**不依赖任何外部音源**，这一步过了说明小智兼容层没问题。

群晖 SSH 里另外两条：

```bash
sudo docker logs MyXiaoZhi_MediaServer --tail 20
# 应看到 [mini-lx] Web UI ... (v1.7.71) 和 [ap] 转码就绪：ffmpeg 8.0.1 → pcm_u8/24000/1
```

### 6.2 打开 Web 控制台

浏览器访问 `http://<NAS IP>:8100`，顶栏能看到版本 `1.7.71`：

- **音源** 页：落雪 docker 地址应为 `http://lxserver:9527`（来自 compose 的 `LX_ADDR`；不用手填，保存时自动跑连通自检）。三块开关默认全开：本地音乐 / 在线音乐 / 网络电台；默认音质保持 `128k`。
- **曲库** 页：能看到本地歌、在线池、电台；把歌放进 `/volume1/music` 后，点页面上「重扫磁盘」（等价 `GET /api/reindex`），首次扫描 1000+ 首需要等一会儿，扫完写入 `files/local_cache.json`，以后秒回。
- 想让浏览器跑 `/api/lx/selftest` 五步自检：打开 `http://<NAS IP>:8100/api/lx/selftest`（或音源页「测一下」）。

### 6.3 落雪 lxserver 初始设置（在线音乐必需）

1. 浏览器打开 `http://<NAS IP>:9527/admin`。
2. 用默认管理员密码 `123456` 登录后 **立刻改掉密码**（系统设置里改）。
3. 有自定义音源（订阅源）的，在落雪后台按桌面版同样方式导入 —— 服务端跑的就是落雪原版 `musicSdk`，默认不预置任何第三方音源。
4. 用「具名用户」的话，在落雪后台建一个持久化 API Token；回到 8100 的 **音源** 页把「用户名 / Token」填上。用 open 公开用户就留空。
5. 验证落雪通不通：`curl -s "http://<NAS IP>:8100/api/lx/selftest"`，五步（首页 → 出网 → 搜索 → 取链 → 直链验真）全绿即可。在线歌播不了 / 每 30 秒切歌，基本都是这一步没过。

### 6.4 落雪已经装在别处 / 想分开部署

- **推荐**：用本手册的一体 compose（同项目、同网络，`LX_ADDR=http://lxserver:9527` 按服务名解析，最省心）。
- 落雪已在**另一个 Container Manager 项目**或旧容器里：把本 compose 里 `lxserver:` 段、`depends_on` 删掉，`LX_ADDR` 改成落雪的真实地址。注意群晖上**跨项目/默认 bridge 不认容器名**，也不能保证能访问 NAS 的 LAN IP 回环 —— 用 `sudo docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' lxserver` 查落雪容器内网 IP，写成 `http://<容器IP>:9527`（容器重建后 IP 可能变，需同步改）；或者最稳的，还是把落雪挪进同一个 compose 项目。
- 修改落雪地址也可以不改 compose，直接在 Web 音源页保存（写入 `files/my_lx`）；但 env `LX_ADDR` 优先级更高，两者都设时以 env 为准。

### 6.5 群晖防火墙放行（如果启用了防火墙）

控制面板 → **安全性** → **防火墙** → 编辑规则 → 新增：

| 端口 | 协议 | 来源 | 用途 |
|---|---|---|---|
| `8100` | TCP | 局域网（`192.168.x.0/24` 或全部） | 媒体服务：Web 控制台 + 设备拉流 |
| `9527` | TCP | 局域网 / 仅 NAS 本机管理 | 落雪管理后台与取链（设备不直接访问它，媒体服务容器内访问） |

路由器不需要做端口映射（纯局域网）。防火墙没启用的话可以跳过，但设备能连上、网页打不开或反过来，先来查这里。

---

## 7. 设备侧接入

| 设备 | 怎么填 | 地址 |
|---|---|---|
| **AlphaPi STEM**（小智固件 V2.4.13） | 长按 A 键 2 秒进配网门户 `192.168.4.1` → 「我的媒体库」填 **NAS 的局域网 IP**，端口默认 8100 → 保存后说一句「启用我的媒体库」 | `http://<NAS IP>:8100`（设备内部走 `/ap/play`、`/ap/index.json`，自动 8bit/24k 裸 PCM） |
| **R1 音箱**（小智客户端） | 音箱控制台 `http://<音箱IP>:8080` → 音乐源 → 粘贴后「保存并重载」 | `http://<NAS IP>:8100/index.json` |

- 设备与 NAS 必须同一网段；DS920+ 如果开了访客网络 / VLAN 隔离，把设备所在网段加进白名单。
- 网页上还能在「播放记录」看到设备按 MAC 上报的播放 / 续播进度；「设备分组」里可以给多台设备共享进度。

---

## 8. 日常运维（群晖口径）

| 操作 | 图形界面 | SSH |
|---|---|---|
| 看容器状态 | Container Manager → 容器（`MyXiaoZhi_MediaServer` 应为 healthy） | `sudo docker ps` |
| 看日志 | 容器 → 选中 → 日志 | `sudo docker logs -f --tail 100 MyXiaoZhi_MediaServer` |
| 重启 | 容器 → 选中 → 重新启动 | `sudo docker restart MyXiaoZhi_MediaServer lxserver` |
| 停止 | 项目 → 选中 → 停止 | `cd /volume1/docker/myxiazhi-mediaserver && sudo docker compose stop` |
| 重扫本地曲库 | Web → 曲库 → 重扫磁盘 | `curl http://<NAS IP>:8100/reindex` |
| **备份** | 定期备份 `/volume1/docker/myxiazhi-mediaserver/files` 整个目录（配置 / 电台 / 播放记录 / 缓存） | `tar czf /volume1/backup/ms-files-$(date +%F).tar.gz -C /volume1/docker/myxiazhi-mediaserver files` |

- 容器重建、镜像升级、群晖重启都不影响 `files/` 里的数据；**只要别删这个目录，也别把 `./files` 挂载漏掉**。
- 群晖「存储空间分析 / 清理」如果开了快照回收，注意别把 docker 共享文件夹清掉；Docker 数据本身在 Container Manager 的管理目录里，不要手工删。
- CPU / 内存：DS920+ 的 J4125 跑一路小智 8bit/24k 转码很轻松（x86 实测降档转码 20~40 倍实时），空闲时两个容器加起来内存占用很小；若听在线歌总在缓冲，优先把默认音质改回 `128k`，而不是怪 NAS。

---

## 9. 升级与回滚

**升级到新版本**（假设发布了 `1.7.72`）：

1. 先用上面的备份命令备份一份 `files/`（README 约定跨版本一般无需迁移，备份图安心）。
2. 拉新镜像：Container Manager → 注册表 → 下载 `hintcnuie/myxiazhi-mediaserver:1.7.72`（或 SSH `sudo docker pull ...`）。
3. 改标签：编辑 `/volume1/docker/myxiazhi-mediaserver/docker-compose.yml` 里的 `image:` 行：
   - 简单改法：`image: hintcnuie/myxiazhi-mediaserver:1.7.72`
   - 或者不直接改文件，在同目录建 `.env` 写一行 `MS_TAG=1.7.72`（compose 里是 `${MS_TAG:-1.7.71}`，`.env` 优先）
4. 应用：Container Manager → 项目 → 选中 `myxiazhi-mediaserver` → **操作 → 重新构建 / 启动**（或 SSH `cd /volume1/docker/myxiazhi-mediaserver && sudo docker compose pull && sudo docker compose up -d`）。
5. 验证：`curl -s http://<NAS IP>:8100/api/health` 看 `ver` 是否为新版本，`/api/ap/selftest` 是否仍 `ok:true`。

**回滚**：把 `image:` 标签 / `.env` 的 `MS_TAG` 改回 `1.7.71`，再执行一次 `pull` + `up -d`。`files/` 不动，播放记录和配置都在。

**从源码构建的旧部署迁移到本镜像版**：

```bash
# 旧目录里先停旧容器（只删容器，不动 files/）
sudo docker compose down
# 把旧 files/ 整体拷到新目录
cp -a /volume1/docker/<旧目录>/files/. /volume1/docker/myxiazhi-mediaserver/files/
# 回到本手册 §5 启动
```

---

## 10. 常见问题（群晖专项）

| 现象 | 原因 / 处理 |
|---|---|
| 注册表搜索不到 `hintcnuie/myxiazhi-mediaserver` / 下载卡住超时 | 群晖直连 Docker Hub 不通：配注册表镜像 / 代理，或按 §3 方法 C 在电脑上 `docker save` 后导入 |
| 容器反复重启，日志 `exec format error` | 镜像架构与本机 CPU 不匹配：在线拉取会自动选层一般不会出现；多半是离线 `docker save` / `load` 用了别的架构 tar。确认群晖 CPU 架构（DS920+ 的 J4125 是 `amd64`），用 `docker pull --platform linux/amd64` 重新导出导入；仅 32 位 ARM（armv7）群晖没有现成镜像，需源码构建 |
| 启动报端口被占用 (`address already in use`) | 8100 或 9527 被旧容器占了。Container Manager → 容器，停掉 `r1-music` / `mini-lx` / 旧的 `lxserver`；SSH `sudo ss -tlnp \| grep -E '8100\|9527'` 查占用 |
| 容器 Running 但一直不是 healthy | 等 1~2 分钟（HEALTHCHECK 30s/次）；还不行看 `sudo docker logs MyXiaoZhi_MediaServer`。健康检查只打 `http://127.0.0.1:8100/api/health` |
| 改了音源/开关没保存，或重启后配置丢 | 没挂 `files/` 或目录不可写：compose 必须有 `/volume1/docker/myxiazhi-mediaserver/files:/app/files` 且 `user: "0:0"`；`ls -ld .../files` 确认目录存在 |
| Web 音源页存了地址，健康检查里 `lx` 仍为空 | compose 里 `LX_ADDR` 没生效或拼写错；env 优先于 `files/my_lx`。确认 `docker exec MyXiaoZhi_MediaServer env \| grep LX_ADDR` |
| `/api/lx/selftest` 卡在取链/直链 | 落雪后台没导入音源、没改默认密码被拦，或落雪地址写成了 NAS 的 LAN IP（容器内可能不通）。同项目用 `http://lxserver:9527`；跨项目用容器内网 IP |
| 网页能开，音箱 / AlphaPi 连不上 | 填了 `localhost` 或 QuickConnect 域名；群晖防火墙没放行 8100；设备与 NAS 不在同一网段。设备里必须填 `http://<NAS IP>:8100` |
| 小智侧没声音 / 嘈杂 | 确认 compose 里 `AP_TRANSCODE=auto`、`AP_RATE=24000`、`AP_BITS=8`、`AP_CH=1` 没改；`/api/whoami` 看识别结果、`/api/ap/selftest` 看转码；`/api/health` 的 `ap.ok` 必须为 `true` |
| 在线歌播 30 秒就切下一首 | 落雪没配好或挂了，跑 `/api/lx/selftest` 定位；在线歌总缓冲就回音源页把默认音质改 `128k` |
| 本地中文歌名乱码 | 老 MP3 的 ID3 标签是 GBK 却声明 ISO-8859-1，服务端已自动还原，无需处理 |
| 通过反向代理（Lucky / 群晖反向代理）给设备用域名访问 | 需要把对外 base 写进 `files/my_base`（容器内地址不能带路径前缀）；局域网内直接 IP 访问不需要 |
| DSM 升级 / 套件升级后容器没自启 | 群晖重启后 Container Manager 一般会自动拉起（compose 里已设 `restart: unless-stopped`）；偶尔套件更新会停在停止状态，Container Manager → 项目里点启动即可 |

日志集中在 `sudo docker logs MyXiaoZhi_MediaServer`；设备侧日志可落到 `files/devlog.txt`（Web 播放记录页也能看）。

---

## 附录：本文参照的群晖环境

> 以下仅列出与部署相关的硬件 / 系统信息，**不包含**该机序列号、Synology 账号、QuickConnect ID 等私密信息（原始系统信息截图不随文档公开）。

| 项目 | 值 |
|---|---|
| 产品型号 | Synology DS920+（4 盘位） |
| CPU | Intel Celeron J4125（4 核，x86_64 / amd64） |
| 系统版本 | DSM 7.4.1-90080 Update 2 |
| 容器套件 | Container Manager（Docker 引擎 + Compose v2） |
| 架构匹配 | 本机为 `amd64`；Docker Hub 镜像 `hintcnuie/myxiazhi-mediaserver` 为 `linux/amd64` + `linux/arm64` 多架构索引，本机自动取 `linux/amd64` 原生运行，无需模拟 / 转译 |
| 已验证镜像 | `hintcnuie/myxiazhi-mediaserver:1.7.71`（=`latest`，多架构索引 digest `sha256:34ba6a2719eea9d27288b355c55f7367fbd43ed966b86c1842901d173b9684ae`；amd64 清单 `sha256:5f652414…`，arm64 清单 `sha256:6afbc3e4…`） |

镜像内已冒烟验证的项目（与本章 §6.1 对齐）：`/api/health` 返回 `ver=1.7.71`、`ap.ok=true`；`/api/ap/selftest` 输出 `36000/36000` 字节；Web 控制台首页 200；`/ap/index.json` 正常返回小智曲库；容器内 Node `v20.20.2` + ffmpeg `8.0.1`。