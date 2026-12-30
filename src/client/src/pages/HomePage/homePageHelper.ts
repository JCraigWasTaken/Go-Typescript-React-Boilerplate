import apiClient from '../../api/apiClient';
import generalUtil from '../../utils/generalUtil';

const handleCalculatorClick_Client = (a: number, b: number) => {
  return a + b;
};

const handleCalculatorClick_Server = async (numbers: number[]) => {
  try {
    const { data, error } = await apiClient.POST('/common/sum', {
      body: { numbers },
    });
    if (generalUtil.isError(error) || generalUtil.isError(data)) {
      console.log(generalUtil.isError(error) ? error : data);
      return 0;
    } else if (data?.result === undefined) {
      return 0;
    }
    return data.result;
  } catch (e) {
    console.log(e);
    return 0;
  }
};

const pageLoad = async () => {
  try {
    const { data, error } = await apiClient.GET('/common/health');
    if (generalUtil.isError(error) || generalUtil.isError(data)) {
      console.log(generalUtil.isError(error) ? error : data);
      return 'Not OK';
    } else if (data?.status === undefined) {
      return 'Not OK';
    }
    return 'OK';
  } catch (e) {
    console.log(e);
    return 'Not OK';
  }
};

const helper = {
  handleCalculatorClick_Client,
  handleCalculatorClick_Server,
  pageLoad,
};

export default helper;
