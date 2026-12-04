import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { detectAudioFormat, convertToMp3, filterHallucinations, transcribeBuffer } from "./asr.js";
import { AppError } from "./errors.js";

describe("detectAudioFormat（音频文件魔数校验）", () => {
  test("识别常见合法音频文件头", () => {
    const wav = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
    ]);
    assert.equal(detectAudioFormat(wav), "wav");

    const mp3Id3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]);
    assert.equal(detectAudioFormat(mp3Id3), "mp3");

    const mp3Sync = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
    assert.equal(detectAudioFormat(mp3Sync), "mp3");

    const ogg = Buffer.from("OggS\x00\x02\x00\x00", "latin1");
    assert.equal(detectAudioFormat(ogg), "ogg");

    const flac = Buffer.from("fLaC\x00\x00\x00\x22", "latin1");
    assert.equal(detectAudioFormat(flac), "flac");

    const m4a = Buffer.from([
      0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20,
    ]);
    assert.equal(detectAudioFormat(m4a), "mp4");

    const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42]);
    assert.equal(detectAudioFormat(webm), "webm");
  });

  test("拒绝伪装成音频的非音频/HTML/脚本/空文件", () => {
    assert.equal(detectAudioFormat(Buffer.from("<script>alert(1)</script>")), null);
    assert.equal(detectAudioFormat(Buffer.from("plain text pretending to be audio.mp3")), null);
    assert.equal(detectAudioFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])), null); // PNG
    assert.equal(detectAudioFormat(Buffer.alloc(2)), null);
  });
});

describe("convertToMp3 & transcribeBuffer（防畸形输入崩溃 / EPIPE 护栏）", () => {
  test("向 ffmpeg 喂入超大畸形非音频载荷不会引发未捕获 EPIPE 崩溃进程，而是返回脱敏 AppError", async () => {
    // 构造 128KB 随机垃圾数据，即使 ffmpeg 立即报错关闭 stdin 也不应触发未捕获 EPIPE
    const garbage = Buffer.alloc(128 * 1024, 0x41);
    await assert.rejects(
      () => convertToMp3(garbage, { timeoutMs: 5000 }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        // 有 ffmpeg 时返回 422 无法解析；本机无 ffmpeg 时返回 503 不可用
        assert.ok([422, 503].includes(err.status));
        assert.ok(!err.message.includes("ffmpeg"), "对外错误不得泄露底层 ffmpeg stderr");
        return true;
      }
    );
  });

  test("transcribeBuffer 在发送上游前拒绝伪造 .mp3 扩展名的非法载荷", async () => {
    const prevKey = process.env.VOLCENGINE_API_KEY;
    process.env.VOLCENGINE_API_KEY = "test-key";
    try {
      await assert.rejects(
        () => transcribeBuffer(Buffer.from("<html>xss</html>"), "fake.mp3", "audio/mpeg"),
        (err: unknown) => {
          assert.ok(err instanceof AppError);
          assert.equal(err.status, 400);
          return true;
        }
      );
    } finally {
      if (prevKey === undefined) delete process.env.VOLCENGINE_API_KEY;
      else process.env.VOLCENGINE_API_KEY = prevKey;
    }
  });
});

describe("filterHallucinations", () => {
  test("短幻觉文本整段过滤，长文本仅剔除幻觉句", () => {
    assert.equal(filterHallucinations("感谢收看，请不吝点赞"), "");
    const longDream =
      "我昨晚梦见自己在一个巨大的星光图书馆里寻找一本丢失多年的日记，书架高耸入云仿佛没有尽头，每当我靠近一层木质楼梯就会突然变成缓缓漂浮的发光云梯，远处不断传来温柔清脆的风铃声，我心里既期待又夹杂着一丝紧张，一路沿着旋转的阶梯向上攀登，途中还遇见一位提着油灯的守夜人向我微笑点头，直到推开顶层雕花木门看见一片深蓝色的星海在脚下安静旋转，星光洒满整个屋顶让我瞬间释然，醒来后仍然清晰记得那种久违的宁静与开阔感。感谢收看。";
    assert.ok(longDream.length >= 200);
    const cleaned = filterHallucinations(longDream);
    assert.ok(cleaned.includes("星光图书馆"));
    assert.ok(!cleaned.includes("感谢收看"));
  });
});
