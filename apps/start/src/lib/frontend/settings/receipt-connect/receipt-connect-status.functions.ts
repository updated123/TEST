import { createServerFn } from '@tanstack/react-start'

export type {
  ReceiptConnectCapabilityView,
  ReceiptConnectSessionView,
  ReceiptConnectStatusResult,
} from './receipt-connect-status.server'

export const getReceiptConnectStatus = createServerFn({ method: 'GET' }).handler(
  async () => {
    const { getReceiptConnectStatusAction } = await import(
      './receipt-connect-status.server'
    )
    return getReceiptConnectStatusAction()
  },
)
