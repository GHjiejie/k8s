import { useRef } from 'react'
import { formatCents } from '../catalog.js'
import useDialogFocus from './useDialogFocus.js'

const PAYMENT_LABELS = {
  wechat: '微信支付',
  alipay: '支付宝',
  bank_card: '银行卡',
}

const STATUS_LABELS = {
  paid: '支付成功',
  pending: '等待支付',
  processing: '支付处理中',
  failed: '支付失败',
}

function formatCreatedAt(createdAt) {
  if (!createdAt) return ''
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return createdAt
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Shanghai',
  }).format(date)
}

export default function OrderSuccessDialog({
  order,
  onClose,
  restoreFocusTarget,
  fallbackFocusTarget,
}) {
  const dialogRef = useRef(null)
  const continueRef = useRef(null)
  const statusLabel = STATUS_LABELS[order.status] || `订单状态：${order.status || '未知'}`
  const createdAt = formatCreatedAt(order.createdAt)

  useDialogFocus({
    dialogRef,
    initialFocusRef: continueRef,
    onClose,
    restoreFocusTarget,
    fallbackFocusTarget,
  })

  return (
    <div className="dialog-backdrop">
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="success-heading" className="dialog-card">
        <h2 id="success-heading">{statusLabel}</h2>
        <p>{order.orderNumber}</p>
        {createdAt && <p>下单时间 {createdAt}</p>}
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
