import { useEffect, useRef } from 'react'
import { formatCents } from '../catalog.js'

const PAYMENT_LABELS = {
  wechat: '微信支付',
  alipay: '支付宝',
  bank_card: '银行卡',
}

export default function OrderSuccessDialog({ order, onClose }) {
  const continueRef = useRef(null)

  useEffect(() => {
    const opener = document.activeElement
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    continueRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      opener?.focus()
    }
  }, [onClose])

  return (
    <div className="dialog-backdrop">
      <section role="dialog" aria-modal="true" aria-labelledby="success-heading" className="dialog-card">
        <h2 id="success-heading">支付成功</h2>
        <p>{order.orderNumber}</p>
        <ul>
          {order.items.map((item) => (
            <li key={item.productId}>
              <span aria-hidden="true">{item.illustration}</span>
              <h3>{item.name}</h3>
              <p>{item.package}</p>
              <p>{item.quantity} 份</p>
              <p>{formatCents(item.unitPriceCents)} / 份</p>
              <p>小计 {formatCents(item.lineTotalCents)}</p>
            </li>
          ))}
        </ul>
        <p>支付金额 {formatCents(order.totalCents)}</p>
        <p>{PAYMENT_LABELS[order.paymentMethod] || order.paymentMethod}</p>
        <address>
          <p>{order.recipient}</p>
          <p>{order.mobile}</p>
          <p>{order.address}</p>
        </address>
        <button ref={continueRef} type="button" onClick={onClose}>继续选购</button>
      </section>
    </div>
  )
}
