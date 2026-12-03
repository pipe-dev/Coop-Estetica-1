import React, { createContext, useContext, useState, useEffect } from 'react'
import { useAdmin } from './AdminContext'

const CartContext = createContext()

const getEffectiveUnitPrice = (p) => {
  const base = Number(p?.price) || 0
  const sale = p?.salePrice !== null && p?.salePrice !== undefined ? Number(p.salePrice) : 0
  return sale > 0 && sale < base ? sale : base
}

export function CartProvider({ children }) {
  const { products: liveProducts = [] } = useAdmin()
  const [cartItems, setCartItems] = useState(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('spa_cart_items')
        return saved ? JSON.parse(saved) : []
      } catch (e) {
        return []
      }
    }
    return []
  })

  const [isCartOpen, setIsCartOpen] = useState(false)
  const [toastMessage, setToastMessage] = useState(null)

  // Keep cart prices, names, and max stock synchronized with live backend catalog
  useEffect(() => {
    if (!Array.isArray(liveProducts) || liveProducts.length === 0) return
    setCartItems(prev => {
      let changed = false
      const next = prev.reduce((acc, item) => {
        const fresh = liveProducts.find(p => p.id === item.id)
        if (!fresh) {
          acc.push(item)
          return acc
        }
        const maxStock = Number(fresh.stock) || 0
        if (fresh.active === false || fresh.status === 'Agotado' || maxStock <= 0) {
          changed = true
          return acc
        }
        const effectivePrice = getEffectiveUnitPrice(fresh)
        const clampedQty = Math.min(item.quantity, maxStock)
        if (clampedQty !== item.quantity || effectivePrice !== item.price || maxStock !== item.stock) {
          changed = true
          acc.push({
            ...item,
            name: fresh.name,
            price: effectivePrice,
            stock: maxStock,
            image: fresh.image || item.image,
            quantity: clampedQty,
          })
        } else {
          acc.push(item)
        }
        return acc
      }, [])
      return changed ? next : prev
    })
  }, [liveProducts])

  useEffect(() => {
    try {
      localStorage.setItem('spa_cart_items', JSON.stringify(cartItems))
    } catch (e) {
      console.error('Error saving cart:', e)
    }
  }, [cartItems])

  const addToCart = (product, quantity = 1) => {
    const fresh = liveProducts.find(p => p.id === product.id) || product
    const maxStock = Number(fresh.stock) || 0
    if (fresh.active === false || fresh.status === 'Agotado' || maxStock <= 0) {
      showToast(`"${fresh.name}" se encuentra agotado temporalmente.`)
      return
    }

    const effectivePrice = getEffectiveUnitPrice(fresh)
    let limitReached = false

    setCartItems(prevItems => {
      const existingIndex = prevItems.findIndex(item => item.id === product.id)
      if (existingIndex > -1) {
        const currentQty = prevItems[existingIndex].quantity
        if (currentQty + quantity > maxStock) {
          limitReached = true
        }
        const updated = [...prevItems]
        updated[existingIndex] = {
          ...updated[existingIndex],
          price: effectivePrice,
          stock: maxStock,
          quantity: Math.min(maxStock, currentQty + quantity)
        }
        return updated
      } else {
        const initialQty = Math.min(maxStock, Math.max(1, quantity))
        return [...prevItems, { ...fresh, price: effectivePrice, stock: maxStock, quantity: initialQty }]
      }
    })

    showToast(
      limitReached
        ? `Stock máximo alcanzado (${maxStock} disponibles) para "${fresh.name}".`
        : `¡"${fresh.name}" añadido al carrito!`
    )
  }

  const removeFromCart = (productId) => {
    setCartItems(prevItems => prevItems.filter(item => item.id !== productId))
  }

  const updateQuantity = (productId, delta) => {
    setCartItems(prevItems => {
      return prevItems.map(item => {
        if (item.id === productId) {
          const fresh = liveProducts.find(p => p.id === item.id) || item
          const maxStock = Number(fresh.stock) > 0 ? Number(fresh.stock) : 99
          const newQty = item.quantity + delta
          if (newQty <= 0) return item
          return { ...item, stock: maxStock, quantity: Math.min(maxStock, newQty) }
        }
        return item
      })
    })
  }

  const clearCart = () => {
    setCartItems([])
  }

  const toggleCart = () => setIsCartOpen(prev => !prev)
  const openCart = () => setIsCartOpen(true)
  const closeCart = () => setIsCartOpen(false)

  const showToast = (msg) => {
    setToastMessage(msg)
    setTimeout(() => {
      setToastMessage(null)
    }, 2800)
  }

  const totalCount = cartItems.reduce((acc, item) => acc + item.quantity, 0)
  const totalAmount = cartItems.reduce((acc, item) => acc + (item.price * item.quantity), 0)

  return (
    <CartContext.Provider
      value={{
        cartItems,
        isCartOpen,
        toastMessage,
        addToCart,
        removeFromCart,
        updateQuantity,
        clearCart,
        toggleCart,
        openCart,
        closeCart,
        totalCount,
        totalAmount
      }}
    >
      {children}
    </CartContext.Provider>
  )
}

export function useCart() {
  const context = useContext(CartContext)
  if (!context) {
    throw new Error('useCart must be used within a CartProvider')
  }
  return context
}
