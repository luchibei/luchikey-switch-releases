// LuchiKey 版：补上应用的插件脚本在控制台窗口里弄坏的两样东西。
//
// Tauri 把每个插件的页面脚本注入应用的所有窗口，显示远程网页的控制台窗口也不例外（连页面里
// 的子框架都有份）。这些脚本把浏览器原有的行为换成调用插件命令，而控制台窗口没有任何
// capability，这些命令一律被拒绝，于是：
//
// 1. opener 插件拦下 `target="_blank"` 的链接和 Ctrl / Shift + 点击，改成调用
//    `plugin:opener|open_url`：控制台里所有「在新窗口打开」的链接点了都没反应（去商店、
//    API 文档、服务条款、付款页的备用链接）。
// 2. dialog 插件把 `window.confirm` 换成一个 async 函数、把 `window.alert` 换成调用插件：
//    `confirm()` 立刻返回一个 Promise（永远算「是」），页面里 `if (!confirm(...)) return`
//    这样的确认形同虚设——删除、实付金额和报价不一致时的确认都被直接跳过，也不弹任何框；
//    `alert()` 什么都不显示。
//
// 这段脚本只注入控制台窗口，排在插件脚本之后执行。彻底的办法是让控制台窗口不带任何插件
// （放到单独的进程里，见 luchikey/README.md「还没做的」）；在那之前由这里兜住。
;(function () {
  if (document.__LUCHIKEY_CONSOLE_PAGE__) return
  Object.defineProperty(document, '__LUCHIKEY_CONSOLE_PAGE__', { value: true })

  // ---------------------------------------------------------------- 确认框和提示框
  //
  // 原生的 confirm / alert 已经被换掉，而且拿不回来：它们是 window 自己的属性（不在原型
  // 上），新建的 iframe 里同样被注入过。插件没有动 `prompt`，它仍然是原生的、会等用户回答
  // 的对话框，所以用它顶上：多一个用不着的输入框，但「确定」和「取消」的含义、以及页面在
  // 用户回答之前停住这两点和原来一样。
  function isNative(fn) {
    try {
      return (
        typeof fn === 'function' &&
        Function.prototype.toString.call(fn).indexOf('[native code]') !== -1
      )
    } catch (_) {
      return false
    }
  }

  var nativePrompt = window.prompt
  // prompt 也不是原生的话就没有能等用户回答的对话框了，不动（换了也不会比现在好）
  if (isNative(nativePrompt)) {
    var ask = function (message) {
      return nativePrompt.call(window, message === undefined ? '' : String(message), '')
    }
    // 只顶替被换掉的：哪天插件不再动它们，这里自动让位给原生的对话框
    if (!isNative(window.confirm)) {
      window.confirm = function (message) {
        return ask(message) !== null
      }
    }
    if (!isNative(window.alert)) {
      window.alert = function (message) {
        ask(message)
      }
    }
  }

  // ---------------------------------------------------------------- 在新窗口打开的链接
  //
  // 抢在 opener 插件之前接手同样的点击，改成 `window.open`：新窗口请求由应用的规则决定去向
  // （文档、服务条款、别的网站交给系统浏览器，其余在本窗口里打开，见 policy.rs 的
  // classify_new_window）。插件的监听器挂在 window 上，这里挂在 document 上：事件冒泡时
  // 先到 document，挂在页面元素上的处理这时已经跑完；这里调用 preventDefault 之后，插件
  // 看到 defaultPrevented 就不再处理。

  // 和插件处理的协议一致：别的（javascript:、blob: 等）它不拦，这里也不碰
  var PROTOCOLS = ['http:', 'https:', 'mailto:', 'luchikey:', 'ccswitch:', 'cherrystudio:']

  function linkOf(evt) {
    var path = typeof evt.composedPath === 'function' ? evt.composedPath() : []
    for (var i = 0; i < path.length; i += 1) {
      var el = path[i]
      if (el && el.nodeType === 1 && String(el.nodeName).toUpperCase() === 'A') {
        return el
      }
    }
    return null
  }

  document.addEventListener('click', function (evt) {
    // 页面已经自己处理了、不是左键、按着 Alt：和插件一样不管（放行 Cmd/Ctrl+Click 新开外链）
    if (evt.defaultPrevented || evt.button !== 0 || evt.altKey) {
      return
    }
    var link = linkOf(evt)
    if (!link || !link.href) return
    if (link.hasAttribute('download')) return
    var rawHref = link.getAttribute('href')
    if (!rawHref || rawHref.charAt(0) === '#') return
    if (!(link.target === '_blank' || evt.ctrlKey || evt.metaKey || evt.shiftKey)) return

    var url
    try {
      url = new URL(link.href)
    } catch (_) {
      // 不是普通地址（比如 SVG 里的 <a>）：留给默认行为
      return
    }
    if (PROTOCOLS.indexOf(url.protocol) === -1) return

    evt.preventDefault()
    window.open(url.href, '_blank', 'noopener,noreferrer')
  })
})()
