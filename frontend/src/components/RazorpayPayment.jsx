/** Pay button + checkout flow. Success shows only after the backend's /payments/verify confirms the signature — Checkout returning control is not payment. */
import { useEffect, useState } from 'react'
import { CheckCircle2, CreditCard, Loader2, TriangleAlert } from 'lucide-react'
import { paymentsApi } from '../services/api.js'
import { apiErrorMessage } from '../services/api.js'
import { openRazorpayCheckout } from '../services/razorpay.js'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export default function RazorpayPayment({
  rideRequest,
  rideOptionId,
  rideOptionName,
  onPaid,
  className = '',
  disabled = false,
}) {
  const [phase, setPhase] = useState('checking')
  const [error, setError] = useState('')
  const [pendingCheckout, setPendingCheckout] = useState(null)
  const rideId = rideRequest?.id

  useEffect(() => {
    if (phase !== 'checking' || rideId == null) return
    let current = true
    paymentsApi.mine(rideId).then((payments) => {
      if (!current) return
      const matching = payments.filter(p => p.ride_request_id === rideId)
      if (matching.some(p => p.status === 'paid')) setPhase('paid')
      else if (matching.some(p => p.status === 'refunded')) setPhase('refunded')
      else setPhase('idle')
    }).catch(() => {
      if (current) setPhase('unavailable')
    })
    return () => { current = false }
  }, [phase, rideId])

  // Cancelled checkout resets to idle so the user can retry cleanly.
  useEffect(() => {
    if (phase !== 'cancelled') return
    const timer = setTimeout(() => setPhase('idle'), 2500)
    return () => clearTimeout(timer)
  }, [phase])

  const handlePay = async () => {
    if (rideRequest?.status !== 'completed') return
    setError('')
    if (phase === 'unavailable') {
      setPhase('checking')
      return
    }
    if (pendingCheckout?.rideId === rideRequest.id) {
      await verifyCheckout(pendingCheckout.response)
      return
    }
    setPhase('creating')
    let checkoutData
    try {
      checkoutData = await paymentsApi.createOrder({
        ride_request_id: rideRequest?.id ?? null,
        ride_option_id: rideOptionId,
      })
    } catch (err) {
      if (err?.response?.status === 409) {
        setError(apiErrorMessage(err, 'Check payment status before retrying.'))
        setPhase('checking')
        return
      }
      setError(apiErrorMessage(err, 'Could not start the payment. Please try again.'))
      setPhase('failed')
      return
    }

    setPhase('paying')
    const result = await openRazorpayCheckout(
      {
        razorpay_key_id: checkoutData.razorpay_key_id,
        razorpay_order_id: checkoutData.razorpay_order_id,
        amount: checkoutData.amount,
        currency: checkoutData.currency,
        customer_name: checkoutData.customer_name,
        customer_email: checkoutData.customer_email,
        customer_phone: checkoutData.customer_phone,
        ride_request_id: checkoutData.ride_request_id,
      },
      {
        onDismiss: () => setPhase('cancelled'),
      },
    )

    if (result.cancelled) {
      setPhase('cancelled')
      return
    }
    if (result.error) {
      setError(result.error.message || 'Checkout failed to open.')
      setPhase('failed')
      return
    }

    await verifyCheckout(result.response)
  }

  const verifyCheckout = async (response) => {
    setPhase('verifying')
    try {
      const verification = await paymentsApi.verify(response)
      if (verification?.verified && verification?.status === 'paid') {
        setPendingCheckout(null)
        setPhase('paid')
        onPaid?.(verification)
        return
      }
      if (verification?.status === 'pending') {
        setPendingCheckout({ response, rideId: rideRequest.id })
        setPhase('pending')
        return
      }
      setError(verification?.message || 'Payment could not be verified.')
      setPhase('failed')
    } catch (err) {
      const detail = err?.response?.data?.detail
      setError(typeof detail === 'string' && detail ? detail : 'Payment verification failed.')
      setPhase('failed')
    }
  }

  const busy = ['checking', 'creating', 'paying', 'verifying'].includes(phase)

  const label =
    phase === 'checking' ? 'Checking payment status…'
    : phase === 'unavailable' ? 'Status unavailable — check again'
    : phase === 'refunded' ? 'Payment refunded'
    : phase === 'creating' ? 'Preparing payment…'
    : phase === 'paying' ? 'Complete payment in checkout'
    : phase === 'verifying' ? 'Verifying payment…'
    : phase === 'pending' ? 'Awaiting capture — check status'
    : phase === 'paid' ? 'Payment successful'
    : phase === 'cancelled' ? 'Payment cancelled — tap to retry'
    : phase === 'failed' ? (pendingCheckout?.rideId === rideRequest?.id ? 'Check payment status again' : 'Payment failed — tap to retry')
    : `Pay ${rideOptionName ? `· ${rideOptionName}` : ''}`

  if (rideRequest?.status !== 'completed') return null

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <Button
        type="button"
        onClick={handlePay}
        disabled={disabled || busy || phase === 'paid' || phase === 'refunded'}
        size="lg"
        className={cn(
          'h-[52px] w-full text-[16px] uber-cta primary-action',
          phase === 'paid' && 'border-black bg-black text-white dark:border-white dark:bg-white dark:text-black',
        )}
      >
        {phase === 'creating' && <Loader2 className="h-4 w-4 animate-spin" />}
        {phase === 'paying' && <CreditCard className="h-4 w-4" />}
        {phase === 'verifying' && <Loader2 className="h-4 w-4 animate-spin" />}
        {phase === 'paid' && <CheckCircle2 className="h-4 w-4" />}
        {(phase === 'failed' || phase === 'cancelled' || phase === 'idle') && <CreditCard className="h-4 w-4" />}
        {label}
      </Button>
      {error && phase !== 'paid' && phase !== 'refunded' && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-[#D93025]/25 bg-[#D93025]/10 px-3 py-2 text-[13px] text-[#D93025]"
        >
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      )}
    </div>
  )
}
