import type { ControlsConfig, MermaidOptions } from 'streamdown'

export const chatMermaidControls = {
  code: false,
  table: false,
  mermaid: {
    copy: true,
    download: true,
    fullscreen: true,
    panZoom: true,
  },
} satisfies ControlsConfig

export const chatMermaidOptions = {
  config: {
    theme: 'base',
    flowchart: {
      diagramPadding: 28,
      nodeSpacing: 64,
      rankSpacing: 86,
      htmlLabels: true,
    },
    themeVariables: {
      background: '#0b1120',
      mainBkg: '#ffffff',
      primaryColor: '#ffffff',
      primaryTextColor: '#0b1220',
      primaryBorderColor: '#1e293b',
      secondaryColor: '#dbeafe',
      secondaryTextColor: '#0b1220',
      secondaryBorderColor: '#2563eb',
      tertiaryColor: '#fef3c7',
      tertiaryTextColor: '#0b1220',
      tertiaryBorderColor: '#d97706',
      clusterBkg: '#111827',
      clusterBorder: '#64748b',
      lineColor: '#e2e8f0',
      textColor: '#e5e7eb',
      edgeLabelBackground: '#ffffff',
      titleColor: '#f8fafc',
      labelTextColor: '#0b1220',
      nodeTextColor: '#0b1220',
      fontFamily:
        'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      fontSize: '16px',
    },
  },
} satisfies MermaidOptions
