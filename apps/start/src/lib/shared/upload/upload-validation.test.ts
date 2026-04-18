import { describe, expect, it } from 'vitest'
import {
  CHAT_ATTACHMENT_UPLOAD_POLICY,
  ORG_KNOWLEDGE_UPLOAD_POLICY,
  getUploadValidationError,
  isAcceptedUploadFile,
} from './upload-validation'

describe('upload validation policies', () => {
  it('accepts plain text files for general chat attachments', () => {
    const file = {
      name: 'pasted-notes.txt',
      type: 'text/plain',
      size: 2048,
    } satisfies Pick<File, 'name' | 'type' | 'size'>

    expect(isAcceptedUploadFile(file, CHAT_ATTACHMENT_UPLOAD_POLICY)).toBe(true)
    expect(getUploadValidationError(file, CHAT_ATTACHMENT_UPLOAD_POLICY)).toBeNull()
  })

  it('accepts plain text mime types with charset parameters', () => {
    const file = {
      name: 'pasted-notes.txt',
      type: 'text/plain;charset=utf-8',
      size: 2048,
    } satisfies Pick<File, 'name' | 'type' | 'size'>

    expect(isAcceptedUploadFile(file, CHAT_ATTACHMENT_UPLOAD_POLICY)).toBe(true)
    expect(getUploadValidationError(file, CHAT_ATTACHMENT_UPLOAD_POLICY)).toBeNull()
  })

  it('accepts markdown files for org knowledge uploads', () => {
    const file = {
      name: 'handbook.md',
      type: 'text/markdown',
      size: 128,
    } satisfies Pick<File, 'name' | 'type' | 'size'>

    expect(isAcceptedUploadFile(file, ORG_KNOWLEDGE_UPLOAD_POLICY)).toBe(true)
    expect(getUploadValidationError(file, ORG_KNOWLEDGE_UPLOAD_POLICY)).toBeNull()
  })

  it('accepts markdown files for general chat attachments', () => {
    const file = {
      name: 'handbook.md',
      type: 'text/markdown',
      size: 128,
    } satisfies Pick<File, 'name' | 'type' | 'size'>

    expect(isAcceptedUploadFile(file, CHAT_ATTACHMENT_UPLOAD_POLICY)).toBe(true)
    expect(getUploadValidationError(file, CHAT_ATTACHMENT_UPLOAD_POLICY)).toBeNull()
  })

  it('rejects empty org knowledge uploads', () => {
    const file = {
      name: 'guide.pdf',
      type: 'application/pdf',
      size: 0,
    } satisfies Pick<File, 'name' | 'type' | 'size'>

    expect(getUploadValidationError(file, ORG_KNOWLEDGE_UPLOAD_POLICY)).toBe('File is empty')
  })
})
