/* ============================================================
 * 小程序侧的 SSE 支持（对应开发计划的 M-Stream）
 *
 * 与桌面端 app/sse-client.cjs 是同一套解析逻辑的两份实现 —— 不是偷懒：
 * 小程序的 require 不能跨出项目根目录，而桌面端那份会拉进 node:http。
 * 改动其中一份时请对照另一份（两处的用例在 test/ 下各有一份，会同时失败）。
 *
 * 两件事必须自己处理，微信不替我们做：
 *   1. onChunkReceived 给的是 ArrayBuffer，得自己解码；
 *   2. **分片边界会切开一个汉字**（UTF-8 一个汉字 3 字节），
 *      逐片解码必然出乱码 —— 所以解码器必须是「增量」的，把不完整的尾巴留到下一片。
 * ============================================================ */

/**
 * 事件分隔符。
 * 刻意不预先把 \r\n 归一化成 \n：一个分片可能正好落在 \r 与 \n 之间，
 * 归一化会把「上一块的 \r」与「下一块的 \n」拼成假空行，凭空切出残缺事件。
 */
var SEPARATORS = ['\r\n\r\n', '\n\n']

function findSeparator(buffer) {
  var best = null
  for (var i = 0; i < SEPARATORS.length; i += 1) {
    var at = buffer.indexOf(SEPARATORS[i])
    if (at !== -1 && (best === null || at < best.at)) best = { at: at, length: SEPARATORS[i].length }
  }
  return best
}

/** 解析一个事件块；只有注释或字段不完整时返回 null（代理常用注释做保活）。 */
function parseBlock(raw) {
  var event = 'message'
  var id = null
  var data = []
  var lines = raw.split('\n')
  for (var i = 0; i < lines.length; i += 1) {
    var clean = lines[i].charAt(lines[i].length - 1) === '\r' ? lines[i].slice(0, -1) : lines[i]
    if (clean === '' || clean.charAt(0) === ':') continue
    var colon = clean.indexOf(':')
    var field = colon === -1 ? clean : clean.slice(0, colon)
    var value = colon === -1 ? '' : clean.slice(colon + 1)
    if (value.charAt(0) === ' ') value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') data.push(value)
    else if (field === 'id') id = value
  }
  if (data.length === 0) return null
  return { event: event, id: id, data: data.join('\n') }
}

/** 增量解析器：喂入任意切分的文本分片，吐出完整事件。 */
function createSseParser() {
  var buffer = ''
  return {
    push: function (chunk) {
      buffer += chunk
      var events = []
      var found = findSeparator(buffer)
      while (found) {
        var raw = buffer.slice(0, found.at)
        buffer = buffer.slice(found.at + found.length)
        var event = parseBlock(raw)
        if (event) events.push(event)
        found = findSeparator(buffer)
      }
      return events
    },
    reset: function () {
      buffer = ''
    },
  }
}

/** 码点 → 字符串，超过基本平面时手工拼一对代理项。 */
function codePointToString(code) {
  if (code <= 0xffff) return String.fromCharCode(code)
  var value = code - 0x10000
  return String.fromCharCode(0xd800 + (value >> 10), 0xdc00 + (value & 0x3ff))
}

/**
 * 增量 UTF-8 解码器。
 *
 * 关键在「凑不齐就留着」：一个 3 字节的汉字被切成 1+2 时，
 * 第一片不能输出任何东西，第二片要和残留字节拼起来再解。
 * 非法起始字节直接跳过（而不是整条流卡死），保证一个坏字节不会毁掉后续内容。
 */
function createUtf8Decoder() {
  var pending = []

  return {
    push: function (chunk) {
      if (typeof chunk === 'string') return chunk
      var bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)
      var data
      if (pending.length) {
        data = new Uint8Array(pending.length + bytes.length)
        data.set(pending, 0)
        data.set(bytes, pending.length)
      } else {
        data = bytes
      }

      var out = ''
      var i = 0
      while (i < data.length) {
        var first = data[i]
        var need = 0
        var code = 0
        if (first < 0x80) {
          out += String.fromCharCode(first)
          i += 1
          continue
        } else if (first >= 0xc2 && first <= 0xdf) {
          need = 1
          code = first & 0x1f
        } else if (first >= 0xe0 && first <= 0xef) {
          need = 2
          code = first & 0x0f
        } else if (first >= 0xf0 && first <= 0xf4) {
          need = 3
          code = first & 0x07
        } else {
          // 0x80~0xc1 / 0xf5~0xff 不可能是合法的起始字节，跳过而不是终止。
          i += 1
          continue
        }
        if (i + need >= data.length) break // 尾巴不完整，留给下一片
        var valid = true
        for (var k = 1; k <= need; k += 1) {
          var next = data[i + k]
          if ((next & 0xc0) !== 0x80) {
            valid = false
            break
          }
          code = (code << 6) | (next & 0x3f)
        }
        if (!valid) {
          i += 1
          continue
        }
        out += codePointToString(code)
        i += need + 1
      }

      pending = []
      for (var j = i; j < data.length; j += 1) pending.push(data[j])
      return out
    },
    reset: function () {
      pending = []
    },
  }
}

module.exports = {
  SEPARATORS: SEPARATORS,
  findSeparator: findSeparator,
  parseBlock: parseBlock,
  createSseParser: createSseParser,
  createUtf8Decoder: createUtf8Decoder,
}
