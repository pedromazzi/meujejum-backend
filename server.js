import express from 'express';
import webpush from 'web-push';
import cors from 'cors';
import dotenv from 'dotenv';
import cron from 'node-cron';
import { writeFileSync, readFileSync, existsSync } from 'fs';

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

// Configurar VAPID
webpush.setVapidDetails(
  process.env.VAPID_SUBJECT,
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);

// Armazenamento simples
const DB_FILE = 'subscriptions.json';

function loadDB() {
  if (!existsSync(DB_FILE)) {
    return { subscriptions: [], scheduledNotifications: [] };
  }
  return JSON.parse(readFileSync(DB_FILE, 'utf-8'));
}

function saveDB(data) {
  writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

// Endpoint: Salvar subscription
app.post('/subscribe', (req, res) => {
  const subscription = req.body;
  console.log('📱 Nova subscription recebida');
  
  const db = loadDB();
  
  // Verificar se já existe
  const exists = db.subscriptions.find(
    s => s.endpoint === subscription.endpoint
  );
  
  if (!exists) {
    db.subscriptions.push({
      ...subscription,
      createdAt: new Date().toISOString()
    });
    saveDB(db);
    console.log('✅ Subscription salva! Total:', db.subscriptions.length);
  }
  
  res.json({ success: true });
});

// Endpoint: Agendar notificação
app.post('/schedule-notification', (req, res) => {
  const { type, intervalMinutes, targetTime, title, body, userId } = req.body;
  
  console.log('📅 Agendando notificação:', { type, intervalMinutes, targetTime });
  
  const db = loadDB();
  
  const notification = {
    id: Date.now().toString(),
    type,
    intervalMinutes,
    targetTime,
    title,
    body,
    userId,
    lastSent: null,
    createdAt: new Date().toISOString()
  };
  
  db.scheduledNotifications.push(notification);
  saveDB(db);
  
  console.log('✅ Notificação agendada!');
  res.json({ success: true, notificationId: notification.id });
});

// Endpoint: Cancelar notificação agendada
app.post('/cancel-notification', (req, res) => {
  const { notificationId } = req.body;
  
  const db = loadDB();
  db.scheduledNotifications = db.scheduledNotifications.filter(
    n => n.id !== notificationId
  );
  saveDB(db);
  
  console.log('🗑️ Notificação cancelada:', notificationId);
  res.json({ success: true });
});

// Endpoint: Testar notificação imediata
app.post('/send-test', async (req, res) => {
  const { subscription } = req.body;
  
  console.log('🧪 Enviando notificação de teste...');
  
  const payload = JSON.stringify({
    title: '🧪 Teste Backend',
    body: 'Se você viu isso, o backend está funcionando! ✅',
    icon: '/icon-192.png',
    badge: '/icon-192.png'
  });
  
  try {
    if (subscription) {
      // Enviar para subscription específica
      await webpush.sendNotification(subscription, payload);
    } else {
      // Enviar para todas
      const db = loadDB();
      for (const sub of db.subscriptions) {
        await webpush.sendNotification(sub, payload);
      }
    }
    
    console.log('✅ Notificação de teste enviada!');
    res.json({ success: true });
  } catch (error) {
    console.error('❌ Erro ao enviar:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Cron job: Verificar notificações agendadas a cada minuto
cron.schedule('* * * * *', async () => {
  const now = new Date();
  const db = loadDB();
  
  console.log(`⏰ Verificando notificações (${now.toLocaleTimeString()})...`);
  
  for (const notification of db.scheduledNotifications) {
    let shouldSend = false;
    
    // Tipo: Intervalo (água)
    if (notification.type === 'water' && notification.intervalMinutes) {
      if (!notification.lastSent) {
        shouldSend = true;
      } else {
        const lastSent = new Date(notification.lastSent);
        const minutesSince = (now - lastSent) / 1000 / 60;
        
        if (minutesSince >= notification.intervalMinutes) {
          shouldSend = true;
        }
      }
    }
    
    // Tipo: Horário específico (jejum)
    if (notification.type === 'fasting' && notification.targetTime) {
      const target = new Date(notification.targetTime);
      
      // Se passou do horário e ainda não enviou
      if (now >= target && !notification.lastSent) {
        shouldSend = true;
      }
    }
    
    if (shouldSend) {
      console.log(`📤 Enviando: ${notification.title}`);
      
      const payload = JSON.stringify({
        title: notification.title,
        body: notification.body,
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: `${notification.type}-${notification.id}`,
        requireInteraction: true
      });
      
      // Enviar para todas subscriptions
      for (const sub of db.subscriptions) {
        try {
          await webpush.sendNotification(sub, payload);
          console.log('✅ Enviado!');
        } catch (error) {
          console.error('❌ Erro ao enviar:', error.message);
          
          // Se subscription expirou, remover
          if (error.statusCode === 410) {
            db.subscriptions = db.subscriptions.filter(
              s => s.endpoint !== sub.endpoint
            );
          }
        }
      }
      
      // Atualizar lastSent
      notification.lastSent = now.toISOString();
      
      // Se foi notificação de jejum (one-time), remover
      if (notification.type === 'fasting') {
        db.scheduledNotifications = db.scheduledNotifications.filter(
          n => n.id !== notification.id
        );
        console.log('🗑️ Notificação one-time removida');
      }
    }
  }
  
  saveDB(db);
});

// Endpoint: Status
app.get('/', (req, res) => {
  const db = loadDB();
  res.json({
    status: 'online',
    subscriptions: db.subscriptions.length,
    scheduledNotifications: db.scheduledNotifications.length,
    uptime: process.uptime()
  });
});

// Endpoint: Limpar dados (dev only)
app.post('/clear-all', (req, res) => {
  saveDB({ subscriptions: [], scheduledNotifications: [] });
  console.log('🗑️ Todos os dados limpos!');
  res.json({ success: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Backend rodando na porta ${PORT}`);
  console.log(`📊 Subscriptions: ${loadDB().subscriptions.length}`);
});