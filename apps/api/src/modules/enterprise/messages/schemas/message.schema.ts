import { defineModel, field } from '../../../../data/schema.ts'

export default defineModel({
  name: 'message',
  versions: [
    {
      version: 1,
      add: {
        request_id: field.text({ max: 96 }),
        sender_name: field.text({ max: 256 }),
        recipient: field.text({ max: 128 }),
        recipient_name: field.text({ max: 256 }),
        subject: field.text({ max: 100 }),
        body: field.text({ max: 4000 }),
        read_at: field.datetime({ required: false }),
      },
      indexes: [
        { fields: ['created_by', 'request_id'], unique: true },
        { fields: ['recipient', 'created_at'] },
        { fields: ['created_by', 'created_at'] },
      ],
    },
    {
      version: 2,
      rename: { subject: 'title' },
      add: { priority: field.enum(['normal', 'urgent']) },
      backfill: { priority: 'normal' },
      indexes: [{ fields: ['recipient', 'read_at', 'created_at'] }],
    },
  ],
})
