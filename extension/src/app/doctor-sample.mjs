// A one-second transport stream (H.264 picture 64x36 at 5 frames a second, AAC sound) for the Doctor's conversion
// self-test. It is synthetic: made by this project with FFmpeg from its built-in test pattern and a sine tone,
//   ffmpeg -f lavfi -i testsrc2=size=64x36:rate=5 -f lavfi -i sine=frequency=440:sample_rate=22050 -t 1
//     -c:v libx264 -profile:v baseline -pix_fmt yuv420p -g 5 -crf 40 -c:a aac -b:a 16k -ac 1 -f mpegts sample.ts
// and contains nothing from any site. 6956 bytes, kept as base64 so that it is part of the reviewed source.
const BASE64 = [
  'R0AREABC8CUAAcEAAP8B/wAB/IAUSBIBBkZGbXBlZwlTZXJ2aWNlMDF3fEPK////////////////////////////////////////////////////////////////////////////////////////////////////',
  '//////////////////////////////////////////////////////////////////////////////////////////9HQAAQAACwDQABwQAAAAHwACqxBLL/////////////////////////////////////////',
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////',
  '/////////////////////0dQABAAArAXAAHBAADhAPAAG+EA8AAP4QHwAC9EuZv/////////////////////////////////////////////////////////////////////////////////////////////////',
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////////R0EAMAdQAACDNn4AAAAB4AAAgIAFIQAH+QkAAAABCfAAAAAB',
  'Z0LACtkEf58BEAAAAwAQAAADAKDxImSAAAAAAWjLgOSyAAABBgX//2ncRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY1IHIzMjIyIGIzNTYwNWEgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxl',
  'ZnQgMjAwMy0yMDI1IC0gaHR0cDovL3d3dy52aWRlb2xHAQARYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTAgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MToweDExMSBtZT1oZXggc3Vi',
  'bWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MCBjcW09MCBkZWFkem9uZT0yMUcBABIsMTEgZmFzdF9wc2tpcD0x',
  'IGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz0xIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJh',
  'aW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAga2V5aW50PTUga2V5aW50RwEAE19taW49MSBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTUgcmM9Y3JmIG1idHJlZT0xIGNy',
  'Zj00MC4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAABZYiEXDGAUs2AD6ymoE399wmJmYv59xVeuFndB5YzqHZZMdh6opNE7x2WXSJHAQAU',
  'qwgkI4YoCgE2cRDgjYKV0RFZEkBMWViukHpXKowbIiJiI7hu0fh3xo79n/qbKn/t3qLHdft6xJsgHuBQkbC8eyLll9hzEbU944CTf84/ecLO9AGMAIzX44HcwJe59xG733EW4vc+4+Y7D07oPROeOyyM5Q7LJjsP',
  'In0TnjsssuUBgDQYB4N3BSp0JXOJ8ihoqMDRW49+CUyFmdTJRFZX1v4jYRW+joXqPMaZfqitRGHdyk1+Vc1DVEcBADVCAP//////////////////////////////////////////////////////////////////',
  '////////////////////pKQTIaXUNIPHCI2LJq2nGAt9mjfOB/SFZDJcylU/GPjsa3w+LbZhuFAA+EPsFh/nGgGIQ7WITWIUk+4pPuY4f/hou3v4fUDDP+W5625i1VsAA0wYAAejr81y3FeMP/0Cvu/IgBBf+USu',
  'eUSuaYp0zn5nvTl8R0AAEQAAsA0AAcEAAAAB8AAqsQSy////////////////////////////////////////////////////////////////////////////////////////////////////////////////////',
  '//////////////////////////////////////////////////////////////////////////////////////////////////////////9HUAARAAKwFwABwQAA4QDwABvhAPAAD+EB8AAvRLmb////////////',
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////',
  '/////////////////////////////////////0dBADaAEAAApl5+AP//////////////////////////////////////////////////////////////////////////////////////////////////////////',
  '//////////////////////////////////////////////////////8AAAHgAACAgAUhAAmFqQAAAAEJ8AAAAAFBmji/nhAqvCyQAYc2jG4BjYNgEe5IEMOWXyULvJJqR0EBMAFAAAABwAPMgIAFIQAH2GH/8VxA',
  'E1/83gIATGF2YzYyLjI4LjEwMgACWKJUUiL+13Wc+/67/Ep4+N5qVNUkLDFYnFYnFYnj3VTRlUxrVdrVlsWJs3GePw2+6VUasKUKVO2KsyVZkn1spVGVRlcZKBgb+jf0YGBgYGBgYGBgYGNmwYGRIgYGBgYGRIpZ',
  'ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZe//FcQBFf/AESktrKc2RHAQERubJc2S5f/0//v8dXL17//1v/f664u9fn/+r/8/fri+L/j/+r/9vjrWp0Hb2kwyDAwMDAzolT1+pivYTi2BGRjEaiKjXFR9Iq',
  'PpFR9N3EqDfTXxiMs5uNT8kb0pgJtRGZFGyKN6KN6IPRRTh56KLoDzIDXQmKnnnnnn+XN//xXEANv/wBIvEREFKrLe+Txf2+3+ntc6alpqpd1wlagFBWikoKCmomqpLTYV4s1kmayEz/x8GT7+5D40cBARLhse/v',
  'CMnxmGf3hD/wYO+8If+GwPeEfHxmGf30A/xmCffQH8mYL99Af+DBOjQEfHDg//FcQA2//ADsMRDUYnmdWr/Na5z/+9z/8/5RNb1uVImXGILxXafoZG6InEZvGzxUftTrswEURnu/TpZp7y0vOJecuDNLEdyUuhBY',
  'pQEJ8+xHtujyK7o02niOxrDNo7zJef+gKMOkrwFIX3efgP/xXEAQf/wBPjEAKlsyMVCCf/++P2J3//b3RwEBE/+f++RM13xKsziVdXQOFffyhrY6RrgjXIgU5ZokcsgPlB2GYYeDEh6wtgvCs3g8GbeAzCkuAYGK',
  'uiMaFwCTom2s/j7d9PQrum4jNxiVCdpiThMZ1Nd4/p2u/W1jtGJBZvKPnoDCIw55wP/xXEALf/wA8DERMjGyU8O9z/4/t/9/83cvfSs1zpXfWt7uxEDR0VSyy/0Of7n68+dQRatWrVqhmghJnx18Webh1VS1YU5V',
  '457ykLptMM5HAQEUZpwMTXY3BOYLqtPA//FcQBK//AE+MQAoWzo5wsOAsJ//+r7cMf/2f4/8//OueNpSxqq6Slh9dfdpuOPLZbUa3lzaurEcuAG70XlA2RxlT5T+dmX+dCZpplnpqS8MKmEdtBaesuabLyvAkIzV',
  'hh6gjxJl8SO2yLZhrZcJXyMgE6JjRVyZ7CiT0H3D6V50qRQTs5CDW0oTJFEuzGm07HDt4cD/8VxACn/8APAxCoLkj5m/Hz//a/T/30cBATV7AP//////////////////////////////////////////////////',
  '/////////////////////////////////////////////////////////////////////////////////////////////////////////////////93EpXGb1G9OemePYEaUfJHy+XyO/GYGHy+Xy2I2RBCCfKZW',
  'GZqP3d0CvoUAiU0ai962KriwrSpVQQ7cR0AAEgAAsA0AAcEAAAAB8AAqsQSy////////////////////////////////////////////////////////////////////////////////////////////////////',
  '//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////9HUAASAAKwFwABwQAA4QDwABvhAPAAD+EB8AAv',
  'RLmb////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////',
  '/////////////////////////////////////////////////////0dBADeXEAAAyYZ+AP//////////////////////////////////////////////////////////////////////////////////////////',
  '/////////////////////////////////////////////////////////////////////////////////////////////////////wAAAeAAAICABSEACxJJAAAAAQnwAAAAAUGaVBP9T4jIR0AREQBC8CUAAcEA',
  'AP8B/wAB/IAUSBIBBkZGbXBlZwlTZXJ2aWNlMDF3fEPK////////////////////////////////////////////////////////////////////////////////////////////////////////////////////',
  '//////////////////////////////////////////////////////////////////////////9HQAATAACwDQABwQAAAAHwACqxBLL/////////////////////////////////////////////////////////',
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////',
  '/////0dQABMAArAXAAHBAADhAPAAG+EA8AAP4QHwAC9EuZv/////////////////////////////////////////////////////////////////////////////////////////////////////////////////',
  '////////////////////////////////////////////////////////////////////////////////////////////////R0EAOJgQAADsrn4A////////////////////////////////////////////////',
  '/////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////wAAAeAAAICABSEA',
  'C57pAAAAAQnwAAAAAUGaYN/rmjJHQQE2AUAAAAHAAyaAgAUhAAndm//xXEASH/wBPjEAKGsqPgSCgLCf/+3uzrx//F7//f/Mpkm9Ki163IBzSW6E65iVgxLcpX0OQAKUyDTChtfPfpITqkJ0SE3SrQkJmhfLLDCo',
  'mswgEzuRy9p16lEFRZGGpbnckt5iIFKimiWHwOUmCIU8OZDsdcwErfecXumFS8LAN0qzUMVAmIRF8si3GjHPh//xXEAK3/wA7DEKYvb16yufHz//a+f/4UcBARf/rUq5dM42Tx5lePig91cxzzzznOqMNznnnUpU',
  '4P6w1N+i1DRG8r0pcpS7YoJ2uiU3z32KuIyivy0dlC6zj//xXEAK3/wA6jEKotMzvOe/n/+37//j/+akSSqkmePK/fyGaTcl5555KWGAe/bHnmSJuc73kxMZ3zk3GvXjnLN9YSeTLIIwhnKyEqmaQxEEYLkkkvTw',
  '//FcQAtf/ADwMQsilrdb3vx8//2/n/3//fUkoTXfGX9va58/RwEBGBBhLWef1/Xqc8JAq/Xo9Y/Xp9cKAozQo6pws/j0Tg6/qZZg78EhewF8lN9lbXEiC24XG3RfgP/xXEARH/wBPjEAKlszDJjBQbhYT//vf7PP',
  'e//r7/+X/WNorWIXElWB6ec/Qjelh1rDrdFPl/N2MZB20uLCgFnWhZ6p1y5cuUUhftDwcKJ5HedA7nsSukYEaHtverGBn/TXztgKjMC6rNAbdoo7ddbs41CO61LnGdlahkeUaqGYAU1HAQEZFiAdaR0c//FcQApf',
  '/ADqMQnjNeZ71zzz//e/b/3//WayJ13WqtXeuK9/gKF6oF0UUULIgS6KKKLRijsjGcdkokTKILdEInYbNgZUMfzUSvESIoi6kVIdOP/xXEAK3/wA7DEKguZWvW88d//3f0/8//1uZxKlVcSvn4X8/FB2GKqJGXLl',
  'fMYGEUUXEiyvjuUjYSqb3c3orlpSGTUenXSgvcsVGS48QoTpgxwmIEt///FcQAsf/ADqMUcBATppAP//////////////////////////////////////////////////////////////////////////////////',
  '////////////////////////////////////////////////////////CgMlN85vx8//2/n/3//W1quiTK18+dV6++xadvn5/Pz80puIQvfTd9Fr+iMXw9XrbLdVbHK2tGQmzoCeyNCqHsVk11qM5CfrrW0yEs6X',
  'R0AAFAAAsA0AAcEAAAAB8AAqsQSy////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////',
  '//////////////////////////////////////////////////////////////////////////////////////////9HUAAUAAKwFwABwQAA4QDwABvhAPAAD+EB8AAvRLmb////////////////////////////',
  '////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////',
  '/////////////////////0dBADmaEAABD9Z+AP//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////',
  '/////////////////////////////////////////////////////////////////////////wAAAeAAAICABSEADSuJAAAAAQnwAAAAAUGagFcbR0EBOwFAAAABwALDgIAFIQAL4tX/8VxACj/8AO4xCkMDJzzz',
  '38//2/f/8f/0VaVOt1eXnfUeuqDWTfOeeec51GDc/NPOfmnE8890HuQnS1HmbVFb2pvqCN7rFY3noKV+A2guALf/8VxAC3/8AOoxC2J3Oued78fP/9r5//h/7xpUM4VU+33j3+AtSliUvPJSxsKDzyXnsXmJdxYh',
  'IkAectTtdeFzErSt6R1gvtjziszeBWltfwDOJwpnwGVHAQEcjLq68P/xXEALH/wA8DELYnJvOee/n/+37//P/61WqtN6ZZ4409/YD9Bz9XrPOc8JBmHR1Rn6go6l0L6mgqMq6sDvitpoMEql1QLGa5sL7D8NrE84',
  'sRbNi5ShPhz/8VxAEv/8AT4xAFakexHCwn//751K8f/xfb/2/7rzLVFcZKuXM1QAEh8QdItuiDzxmOeOZy/79nCQc5HCw6f5npPjP6n+pi/kYHLLxmiLASKNhjGxztHg+ImDMkcBAR3lERHn8Y7HlQABPhqGwUit',
  'DqCzIK84ZURiW04sCe+yvQ2tuw9nzXoa+LU152qLd8s7OqvrGg7s1U9Gjv/xXEAK//wA8jEKIxayeq575//vft/7//vlNbmqlVXFe/xde/wCMq610UUdKyIEKKF0Go6cEVtkbNpsssiijis73UF8hws0ZLX5I4n7',
  'CxNv8EW8aK3z8P/xXEAM3/wBRDETolS+u+cyvf9P/a51aedpFxESQAAAAKHh4eHhRwEBPhQA//////////////////////////EtgeHh4e2feAAAAAAMMRh4eHh4et7AAAAABTuPDw8PPu7gAAAACneMPD/8RHz/',
  'p/SAl/j/EQ+f9PuGf/H+I8D/8VxADH/8AToxC+NzlF9fbfd/fqp7YnGS6skkQO+/v7+/v7zP5s+gaA/8fHx8N5k5/f39/cg/8fHx8ZgM/v7++ggf4+Pj4MAPf394QB8fHxmMAn39/eEAZPj4bAA9/f3AA4A=',
].join('');

export const SAMPLE_SECONDS = 1;

export function sampleBytes() {
  const text = atob(BASE64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return bytes;
}
