/**
 * DSH-Evo 核心数据结构与 Cordis 兼容上下文类型定义
 */
/** 统一解析 ~/.dsh-evo 根目录路径 */
export function resolveEvoRoot(evoRoot) {
    const raw = evoRoot ?? '~/.dsh-evo';
    if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) {
        const home = process.env.USERPROFILE ?? process.env.HOME ?? process.cwd();
        return raw === '~' ? home : home + raw.slice(1);
    }
    return raw;
}
/** 估算文本 Token 数量（保守计权：CJK 约 1.15 Token/字，ASCII 约 0.28 Token/字符） */
export function estimateTokens(text) {
    if (!text)
        return 0;
    let cjk = 0;
    let other = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if ((code >= 0x4e00 && code <= 0x9fff) ||
            (code >= 0x3400 && code <= 0x4dbf) ||
            (code >= 0x3000 && code <= 0x303f) ||
            (code >= 0xff00 && code <= 0xffef)) {
            cjk++;
        }
        else {
            other++;
        }
    }
    return Math.ceil(cjk * 1.15 + other * 0.28);
}
//# sourceMappingURL=types.js.map