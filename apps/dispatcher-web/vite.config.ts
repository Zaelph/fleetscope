// TypeScript | vite.config.ts | static site and portable offline document
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

function offlineDocument(): Plugin {
  return {
    name: 'fleetscope-portable',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const page = bundle['index.html']
      if (page?.type !== 'asset') this.error('Нет index.html')
      const source = String(page.source)
      const inline = source
        .replace(/<script\b[^>]*src="\.\/([^"]+)"[^>]*><\/script>/g, (_, path) => {
          const entry = bundle[path]
          if (entry?.type !== 'chunk' || entry.imports.length || entry.dynamicImports.length)
            throw Error('Нужна единая точка входа JS')
          const js = entry.code.replace(/<\/script/gi, '<\\/script')
          return '<script type="module">' + js + '</script>'
        })
        .replace(/<link\b[^>]*href="\.\/([^"]+\.css)"[^>]*>/g, (_, path) => {
          const css = bundle[path]
          if (css?.type !== 'asset') throw Error('Нет стилей')
          return '<style>' + css.source + '</style>'
        })
      if (!inline.includes('<style>') || !inline.includes('<script type="module">'))
        this.error('Ошибка упаковки offline.html')
      this.emitFile({ type: 'asset', fileName: 'offline.html', source: inline })
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), offlineDocument()],
  build: { outDir: 'dist', sourcemap: 'hidden' },
})
