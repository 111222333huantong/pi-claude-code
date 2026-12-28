// pi-tui 在首次读取 capabilities 时按 COLORTERM/TERM 判断是否 truecolor；
// 宿主终端为 TERM=dumb 或 COLORTERM 为空时，颜色断言会降级成 256 色。
// ESM 静态 import 先于模块体执行，因此测试文件必须把本模块放在第一个 import。
process.env.COLORTERM = "truecolor";
