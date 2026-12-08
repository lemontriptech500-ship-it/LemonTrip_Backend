import { parsePhoneNumberFromString } from 'libphonenumber-js'
import { env } from '../config/env.js'

/**
 * Normalises any phone input to E.164 (e.g. +919876543210) using the same
 * library and default region as the mobile app, so both platforms agree.
 * Returns { e164, digits, nationalNumber, country } or throws.
 */
export function normalizePhone(input) {
  const parsed = parsePhoneNumberFromString(String(input || ''), env.defaultPhoneRegion)
  if (!parsed?.isValid()) {
    const error = new Error('Enter a valid phone number including its country code.')
    error.status = 400
    throw error
  }
  return {
    e164: parsed.number,
    digits: parsed.number.replace(/\D/g, ''),
    nationalNumber: parsed.nationalNumber,
    country: parsed.country,
  }
}

/**
 * Phone numbers saved by the website's email signup were stored exactly as
 * typed (e.g. "98765 43210"), while the app stores E.164. This returns every
 * digit-only form a stored value might take so both match the same person.
 */
export function phoneMatchDigits(normalized) {
  const forms = new Set([normalized.digits])
  // Only for the default region (India) is it safe to also match the bare
  // national number; doing it for every country could collide across countries.
  if (normalized.country === env.defaultPhoneRegion) forms.add(normalized.nationalNumber)
  return [...forms]
}

export async function sendSmsOtp(e164Phone, code) {
  if (env.otpProvider !== 'twilio' || !env.twilioAccountSid || !env.twilioAuthToken || !env.otpSender) {
    const error = new Error('OTP_PROVIDER_NOT_CONFIGURED')
    error.code = 'OTP_PROVIDER_NOT_CONFIGURED'
    throw error
  }
  const credentials = Buffer.from(`${env.twilioAccountSid}:${env.twilioAuthToken}`).toString('base64')
  const body = new URLSearchParams({
    To: e164Phone,
    From: env.otpSender,
    Body: `Your LemonTrip verification code is ${code}. It expires in 5 minutes.`,
  })
  const result = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.twilioAccountSid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })
  if (!result.ok) {
    const error = new Error('OTP_PROVIDER_SEND_FAILED')
    error.code = 'OTP_PROVIDER_SEND_FAILED'
    throw error
  }
}