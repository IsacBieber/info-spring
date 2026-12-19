// 显示偏好只改变版面，不作为样式写入笔记块。行高用百分数，宿主只接收整数。
export const defaults = { face: 0, size: 18, leading: 180, width: 850 }
export type Typography = typeof defaults
export const faces = [
  { label: "黑体", family: "var(--ui-font)" },
  { label: "宋体", family: '"Noto Serif SC", "Songti SC", SimSun, serif' },
  { label: "楷体", family: '"LXGW WenKai", KaiTi, STKaiti, serif' },
] as const
export const spacings = [155, 180, 205]

export function typography(input?: Partial<Typography>, oldWidth?: number): Typography {
  const { face, size, leading } = { ...defaults, ...input }
  const width = input?.width ?? oldWidth ?? defaults.width
  return {
    face: Number.isInteger(face) && faces[face] ? face : defaults.face,
    size: Number.isInteger(size) && size >= 16 && size <= 24 ? size : defaults.size,
    leading: spacings.includes(leading) ? leading : defaults.leading,
    width: Number.isInteger(width) && width >= 480 && width <= 1400 ? width : defaults.width,
  }
}

export function paperStyle({ face, size, leading, width }: Typography) {
  return {
    maxWidth: width,
    "--paper-font": faces[face]?.family ?? faces[0].family,
    "--paper-size": size + "px",
    "--paper-leading": leading / 100,
  }
}
