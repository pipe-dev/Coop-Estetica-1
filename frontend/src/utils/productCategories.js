/**
 * Categorías de productos: texto libre, pero "recordado".
 * Las opciones salen de las categorías que ya usan los productos guardados, más las 4 históricas.
 * Así, una categoría nueva queda disponible para los siguientes productos sin tocar la base de datos.
 */

// Valores antiguos (guardados como código corto) con su nombre visible
const LEGACY_LABELS = {
  facial: 'Cuidado Facial',
  corporal: 'Cuidado Corporal',
  sueros: 'Sueros & Elixires',
  kits: 'Kits de Regalo',
}

export function categoryLabel(value) {
  const clean = String(value || '').trim()
  if (!clean) return 'Sin categoría'
  const legacy = LEGACY_LABELS[clean.toLowerCase()]
  if (legacy) return legacy
  return clean.charAt(0).toUpperCase() + clean.slice(1)
}

/** Lista única (sin repetir por mayúsculas) de categorías disponibles: [{ id, name }] */
export function buildCategoryOptions(products = []) {
  const byName = new Map()
  Object.entries(LEGACY_LABELS).forEach(([id, name]) => byName.set(name.toLowerCase(), { id, name }))
  products.forEach((p) => {
    const raw = String(p?.category || '').trim()
    if (!raw) return
    const name = categoryLabel(raw)
    const key = name.toLowerCase()
    if (!byName.has(key)) byName.set(key, { id: raw, name })
  })
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'))
}

/** Convierte lo que escribió la usuaria en el valor a guardar (reusa uno existente si coincide). */
export function resolveCategoryValue(text, options = []) {
  const clean = String(text || '').trim().replace(/\s+/g, ' ').slice(0, 80)
  if (!clean) return ''
  const lower = clean.toLowerCase()
  const found = options.find((o) => o.name.toLowerCase() === lower || String(o.id).toLowerCase() === lower)
  return found ? found.id : clean
}

const LAST_CATEGORY_KEY = 'spa_last_product_category'

export function getLastProductCategory() {
  try { return localStorage.getItem(LAST_CATEGORY_KEY) || '' } catch { return '' }
}

export function rememberProductCategory(value) {
  try { if (value) localStorage.setItem(LAST_CATEGORY_KEY, value) } catch { /* sin almacenamiento */ }
}
