export const routerModelNames = {
  wave: 'Wave AX1500',
  'wave-plus': 'Wave Plus AX3000',
  'wave-mesh': 'Wave Mesh Plus AX3000',
} as const;
export type RouterModelKey = keyof typeof routerModelNames;
