import { useEffect, useRef, useState } from 'react'
import { formatCents } from '../catalog.js'

export default function CheckoutDialog({ totalCents, pending, onClose, onSubmit }) {
  const [recipient, setRecipient] = useState('')
  const [mobile, setMobile] = useState('')
  const [address, setAddress] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('')
  const [error, setError] = useState('')
  const recipientRef = useRef(null)

  useEffect(() => {
    const opener = document.activeElement
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKeyDown)
    recipientRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      opener?.focus()
    }
  }, [onClose])

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (pending) return
    const invalid = !recipient.trim()
      || !/^1[3-9][0-9]{9}$/.test(mobile.trim())
      || !address.trim()
      || !paymentMethod
    if (invalid) {
      setError('请填写收货人、11 位手机号、收货地址并选择支付方式')
      return
    }

    setError('')
    try {
      await onSubmit({
        recipient: recipient.trim(),
        mobile: mobile.trim(),
        address: address.trim(),
        paymentMethod,
      })
    } catch (submitError) {
      setError(submitError.message)
    }
  }

  return (
    <div className="dialog-backdrop">
      <section role="dialog" aria-modal="true" aria-labelledby="checkout-heading" className="dialog-card">
        <h2 id="checkout-heading">确认订单</h2>
        <button type="button" aria-label="关闭结算" onClick={onClose}>×</button>
        <form onSubmit={handleSubmit}>
          <label>
            收货人
            <input ref={recipientRef} value={recipient} onChange={(event) => setRecipient(event.target.value)} />
          </label>
          <label>
            手机号
            <input inputMode="tel" value={mobile} onChange={(event) => setMobile(event.target.value)} />
          </label>
          <label>
            收货地址
            <textarea value={address} onChange={(event) => setAddress(event.target.value)} />
          </label>
          <fieldset>
            <legend>支付方式</legend>
            <label><input type="radio" name="payment" value="wechat" checked={paymentMethod === 'wechat'} onChange={(event) => setPaymentMethod(event.target.value)} />微信支付</label>
            <label><input type="radio" name="payment" value="alipay" checked={paymentMethod === 'alipay'} onChange={(event) => setPaymentMethod(event.target.value)} />支付宝</label>
            <label><input type="radio" name="payment" value="bank_card" checked={paymentMethod === 'bank_card'} onChange={(event) => setPaymentMethod(event.target.value)} />银行卡</label>
          </fieldset>
          {error && <p role="alert">{error}</p>}
          <button type="submit" disabled={pending}>
            {pending ? '支付处理中…' : `确认支付 ${formatCents(totalCents)}`}
          </button>
        </form>
      </section>
    </div>
  )
}
