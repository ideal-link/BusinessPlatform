import { defineModel, field } from '../../../../data/schema.ts'

const priority = {
  column: 'priority',
  label: '优先级',
  labels: { normal: '普通', urgent: '紧急' },
}
export default defineModel({
  name: 'message',
  classification: {
    kind: 'mixed',
    reportingFields: ['priority', 'read_at', 'recipient'],
    privateFields: ['request_id', 'sender_name', 'recipient_name', 'title', 'body'],
  },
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
    {
      version: 3,
      reporting: {
        key: 'messages',
        label: '消息收发与阅读',
        arrays: {
          sent: { label: '发送量', at: 'created_at', units: { priority } },
          delivered: {
            label: '接收量',
            at: 'created_at',
            subject: 'recipient',
            units: {
              priority,
              acknowledged: {
                label: '已读',
                inverse: '未读',
                column: 'read_at',
                present: true,
                unit: '条',
              },
            },
          },
          opened: { label: '首次阅读量', at: 'read_at', subject: 'recipient', units: { priority } },
        },
      },
      indexes: [
        { fields: ['sent_department', 'sent_post', 'created_at'] },
        { fields: ['delivered_department', 'delivered_post', 'created_at'] },
        { fields: ['opened_department', 'opened_post', 'read_at'] },
      ],
    },
  ],
})
