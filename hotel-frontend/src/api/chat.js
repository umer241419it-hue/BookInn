import api from './axiosClient';

export const sendChatMessage = async ({ message, history = [] }) => {
  const response = await api.post('/chat', { message, history });
  return response.data;
};
